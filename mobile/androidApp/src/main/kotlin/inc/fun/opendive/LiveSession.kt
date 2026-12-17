package inc.`fun`.opendive

import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import inc.`fun`.opendive.live.LiveSelection
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/**
 * One live provider session: WebSocket, screen JPEG stream, microphone PCM,
 * model audio playback, and serialized tool calls against the foreground
 * service's executor and overlays.
 */
internal class LiveSession(
    private val owner: SkydiveForeground,
    private val selection: LiveSelection,
    private val apiKey: String,
    private val resultCode: Int,
    private val projectionData: Intent,
    private val onDone: (String?) -> Unit,
) : AutoCloseable {
    private val main = Handler(Looper.getMainLooper())
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val lock = Any()

    @Volatile
    private var closed = false
    private var ended = false
    @Volatile
    private var ready = false
    private var lastError: String? = null
    @Volatile
    private var backend: LiveBackend? = null
    private var capture: LiveScreenCapture? = null
    private var mic: LiveMic? = null
    private var player: LiveAudioPlayer? = null
    private var toolRunner: LiveToolRunner? = null
    private var toolJob: Job? = null
    private var toolBusy = false
    private val activeToolIds = mutableSetOf<String>()
    private var resumeHandle: String? = null
    private val agentText = StringBuilder()
    private val userText = StringBuilder()
    private val startedAt = SystemClock.elapsedRealtime()
    @Volatile
    private var lastRequestAt = 0L
    @Volatile
    private var lastSpeechEndAt = 0L
    @Volatile
    private var lastResultAt = 0L
    @Volatile
    private var lastMicAudioAt = 0L
    private var lastActionAt = 0L
    @Volatile
    private var userSpeaking = false
    private var firstAudioLogged = false
    private var lastFrameSentAt = 0L
    private var lastModelThumb: GrayThumb? = null
    private var pendingFrameSend = false
    @Volatile
    private var latest: LiveFrame? = null

    private val frameSender = Runnable { flushChangedFrame() }

    fun start() {
        if (closed) return
        player = LiveAudioPlayer()
        toolRunner = LiveToolRunner(this, owner)
        val screenCapture = LiveScreenCapture(
            owner,
            resultCode,
            projectionData,
            object : LiveScreenCapture.Listener {
                override fun onFrame(frame: LiveFrame) {
                    main.post { handleFrame(frame) }
                }
                override fun onStopped(reason: String) {
                    main.post { finish(reason) }
                }

                override fun onError(message: String) {
                    main.post { finish(message) }
                }
            },
        )
        capture = screenCapture
        screenCapture.start(owner.currentBounds(), owner.currentDensity())
        connect()
    }

    private fun connect() {
        val listener: (LiveEvent) -> Unit = { event ->
            main.post { if (!closed) handleEvent(event) }
        }
        val options = LiveOptions(
            apiKey = apiKey,
            model = selection.model,
            prompt = LiveTools.PROMPT,
            tools = liveTools(),
            resumeHandle = resumeHandle,
            onResumeHandle = { handle -> resumeHandle = handle },
        )
        Log.i("Opendive", "Connecting ${selection.provider.name.lowercase()} ${selection.model}")
        backend = createLiveBackend(selection.provider, options, listener)
    }

    private fun handleFrame(frame: LiveFrame) {
        if (closed) return
        if (!owner.onLiveFrame(frame)) return
        synchronized(lock) { latest = frame }
        if (ready) streamFrame(frame)
    }

    /**
     * Mirrors the desktop frame loop: stream changed frames at the provider
     * max FPS while active and slower when idle, with a 60 s keepalive so the
     * live session does not time out on a still screen.
     */
    private fun streamFrame(frame: LiveFrame) {
        val now = SystemClock.uptimeMillis()
        val changed = lastFrameSentAt == 0L || ScreenDiff.changed(lastModelThumb, frame.thumb)
        if (!changed) {
            if (lastFrameSentAt == 0L || now - lastFrameSentAt >= FRAME_KEEPALIVE_MS) sendFrame(frame)
            return
        }
        val gap = frameGapMs(now)
        val elapsed = now - lastFrameSentAt
        if (lastFrameSentAt == 0L || elapsed >= gap) {
            sendFrame(frame)
        } else {
            scheduleFrameSend(gap - elapsed)
        }
    }

    private fun frameGapMs(now: Long): Long {
        val active = userSpeaking || now - lastActionAt < FRAME_ACTIVE_WINDOW_MS
        val minGap = 1000L / (backend?.maxFps ?: 1).coerceAtLeast(1)
        return if (active) minGap else maxOf(minGap, FRAME_IDLE_GAP_MS)
    }

    private fun scheduleFrameSend(delayMs: Long) {
        if (pendingFrameSend || closed) return
        pendingFrameSend = true
        main.postDelayed(frameSender, delayMs.coerceAtLeast(1))
    }

    private fun flushChangedFrame() {
        pendingFrameSend = false
        if (closed || !ready) return
        val frame = latestFrame() ?: return
        val now = SystemClock.uptimeMillis()
        val gap = frameGapMs(now)
        val elapsed = now - lastFrameSentAt
        if (lastFrameSentAt != 0L && elapsed < gap) {
            scheduleFrameSend(gap - elapsed)
            return
        }
        if (!ScreenDiff.changed(lastModelThumb, frame.thumb)) return
        sendFrame(frame)
    }

    private fun sendFrame(frame: LiveFrame) {
        val active = backend ?: return
        lastFrameSentAt = SystemClock.uptimeMillis()
        lastModelThumb = frame.thumb
        active.sendFrame(frame.jpeg)
    }

    private fun handleEvent(event: LiveEvent) {
        when (event) {
            LiveEvent.Ready -> onReady()
            LiveEvent.SpeechStart -> {
                val now = SystemClock.uptimeMillis()
                val micAge = if (lastMicAudioAt <= 0L) Long.MAX_VALUE else now - lastMicAudioAt
                if (micAge > SPEECH_START_FRESH_MS) {
                    Log.i("Opendive", "Live speech start ignored stale (micAudioAge=${if (micAge == Long.MAX_VALUE) "-" else "${micAge}ms"})")
                } else {
                    userSpeaking = true
                    toolJob?.cancel()
                    owner.abortInput()
                    firstAudioLogged = false
                    Log.i("Opendive", "Live speech start micAudioAge=${micAge}ms")
                }
            }
            LiveEvent.SpeechEnd -> {
                userSpeaking = false
                lastSpeechEndAt = SystemClock.uptimeMillis()
                Log.i("Opendive", "Live speech end")
            }
            is LiveEvent.UserTranscript -> {
                if (event.final) {
                    val transcript = event.text.trim()
                    userText.setLength(0)
                    userText.append(transcript)
                    Log.i(
                        "Opendive",
                        "User transcript final (${transcript.length} chars) afterSpeechEnd=${since(lastSpeechEndAt)}",
                    )
                } else if (userText.length < 8192) {
                    userText.append(event.text)
                }
            }
            is LiveEvent.AgentText -> {
                if (event.final) {
                    val text = agentText.toString().trim()
                    agentText.setLength(0)
                    if (text.isNotEmpty()) {
                        Log.i("Opendive", "Agent reply (${text.length} chars) afterRequest=${since(lastRequestAt)}")
                        owner.label(text.take(600))
                    }
                } else if (agentText.length < 8192) {
                    agentText.append(event.text)
                }
            }
            is LiveEvent.AgentAudio -> {
                if (!firstAudioLogged) {
                    firstAudioLogged = true
                    Log.i(
                        "Opendive",
                        "Live first audio afterResult=${since(lastResultAt)} afterRequest=${since(lastRequestAt)}",
                    )
                }
                player?.enqueue(event.pcm, event.sampleRate)
            }
            is LiveEvent.ToolCall -> {
                firstAudioLogged = false
                lastActionAt = SystemClock.uptimeMillis()
                Log.i(
                    "Opendive",
                    "Live toolCall ${event.calls.joinToString(",") { it.name }} afterResult=${since(lastResultAt)} afterSpeechEnd=${since(lastSpeechEndAt)} afterRequest=${since(lastRequestAt)}",
                )
                handleToolCalls(event.calls)
            }
            is LiveEvent.ToolCancel -> {
                if (event.ids.any { it in activeToolIds }) {
                    toolJob?.cancel()
                    owner.abortInput()
                }
            }
            LiveEvent.Interrupted -> {
                player?.flush()
                agentText.setLength(0)
                Log.i("Opendive", "Live interrupted")
            }
            LiveEvent.TurnComplete -> Log.i(
                "Opendive",
                "Live turn complete afterResult=${since(lastResultAt)} afterRequest=${since(lastRequestAt)}",
            )
            is LiveEvent.Error -> {
                val message = clean(event.message)
                Log.w("Opendive", "Live error: $message")
                if (!ready) {
                    lastError = if (message.startsWith("Live error", ignoreCase = true)) message else "Live error: $message"
                } else {
                    owner.label("Live error: $message".take(300))
                }
            }
            is LiveEvent.Closed -> {
                if (closed) return
                val reason = when {
                    ready -> "Connection lost"
                    lastError != null -> lastError
                    else -> event.reason?.takeIf { it.isNotBlank() }?.let { "Connection closed: $it" } ?: "Connection failed"
                }
                finish(reason)
            }
        }
    }

    private fun onReady() {
        if (closed || ready) return
        ready = true
        lastError = null
        agentText.setLength(0)
        userText.setLength(0)
        Log.i("Opendive", "Live ready ${selection.provider.name.lowercase()} ${selection.model} in ${SystemClock.elapsedRealtime() - startedAt} ms")
        owner.onLiveReady()
        latest?.let { sendFrame(it) }
        val active = backend ?: return
        val audio = LiveMic(
            owner,
            active.audioRate,
            onPcm = { pcm ->
                if (!closed && ready) {
                    lastMicAudioAt = SystemClock.uptimeMillis()
                    backend?.sendAudio(pcm)
                }
            },
            onError = { message ->
                main.post { if (!closed) finish(message) }
            },
        )
        mic = audio
        audio.start()
    }

    private fun handleToolCalls(calls: List<LiveToolCall>) {
        if (calls.isEmpty() || closed || !ready) return
        val active = backend ?: return
        if (toolBusy) {
            scope.launch {
                for (call in calls) {
                    active.sendToolResult(
                        call.id,
                        call.name,
                        "Busy: another action is still running. Wait for its result or the next frame before acting again.",
                        latestFrame()?.jpeg,
                    )
                }
            }
            return
        }
        val runner = toolRunner ?: return
        toolBusy = true
        activeToolIds.clear()
        activeToolIds.addAll(calls.map { it.id })
        toolJob = scope.launch {
            try {
                for (call in calls) {
                    if (!isActive || closed) break
                    runner.handle(call, active)
                }
            } finally {
                toolBusy = false
                activeToolIds.clear()
            }
        }
    }

    fun interrupt() {
        toolJob?.cancel()
        player?.flush()
    }

    fun resize(bounds: android.graphics.Rect) {
        capture?.resize(bounds, owner.currentDensity())
    }

    fun latestFrame(): LiveFrame? = synchronized(lock) { latest }

    fun noteAction() {
        lastActionAt = SystemClock.uptimeMillis()
    }

    fun noteToolResultSent() {
        lastResultAt = SystemClock.uptimeMillis()
        lastActionAt = lastResultAt
    }

    fun sendText(text: String): Boolean {
        val active = backend ?: return false
        if (closed || !ready || text.isBlank()) return false
        lastRequestAt = SystemClock.uptimeMillis()
        lastMicAudioAt = 0L
        firstAudioLogged = false
        Log.i("Opendive", "Live text request len=${text.length}")
        active.sendText(text)
        return true
    }

    private fun since(mark: Long): String =
        if (mark <= 0L) "-" else "${SystemClock.uptimeMillis() - mark}ms"

    suspend fun waitForFreshFrame(afterStamp: Long, timeoutMs: Long): LiveFrame? {
        val deadline = SystemClock.uptimeMillis() + timeoutMs
        var frame = latestFrame()
        while ((frame == null || frame.stamp <= afterStamp) && SystemClock.uptimeMillis() < deadline && !closed) {
            delay(20)
            frame = latestFrame()
        }
        return frame
    }

    /**
     * Desktop-style settle wait: wait at least minMs for a real pixel change,
     * then return once the screen has been visually quiet for settleMs (or
     * timeoutMs passes). The capture pipeline runs at 4 FPS so normal actions
     * finish in a few hundred milliseconds.
     */
    suspend fun waitForSettledFrame(before: LiveFrame?, opts: SettleOptions): Pair<LiveFrame?, Boolean> {
        val started = SystemClock.uptimeMillis()
        val deadline = started + opts.timeoutMs
        while (SystemClock.uptimeMillis() < started + opts.minMs && !closed) delay(20)
        var latest = latestFrame()
        if (closed) return latest to false
        val beforeThumb = before?.thumb
        if (before == null || beforeThumb == null) {
            val changed = latest != null && before != null && latest.stamp != before.stamp
            return latest to changed
        }
        var seenStamp = latest?.stamp ?: Long.MIN_VALUE
        var seenThumb = latest?.thumb
        var prevThumb = beforeThumb
        var lastChangeAt = SystemClock.uptimeMillis()
        fun isChanged(): Boolean {
            val thumb = seenThumb ?: return false
            return ScreenDiff.diff(beforeThumb, thumb)?.changed == true
        }
        while (SystemClock.uptimeMillis() < deadline && !closed) {
            val frame = latestFrame()
            if (frame != null) {
                latest = frame
                if (frame.stamp != seenStamp) {
                    seenStamp = frame.stamp
                    val nextThumb = frame.thumb
                    if (nextThumb != null) {
                        if (prevThumb != null && ScreenDiff.diff(prevThumb, nextThumb)?.changed == true) {
                            lastChangeAt = SystemClock.uptimeMillis()
                        }
                        seenThumb = nextThumb
                        prevThumb = nextThumb
                    }
                }
            }
            if (isChanged() && SystemClock.uptimeMillis() - lastChangeAt >= opts.settleMs) break
            delay(20)
        }
        return latest to isChanged()
    }

    private fun clean(message: String): String {
        val redacted = if (apiKey.isBlank()) message else message.replace(apiKey, "[redacted]")
        return redacted.take(240)
    }

    private fun finish(reason: String?) {
        if (closed || ended) return
        ended = true
        onDone(reason)
    }

    override fun close() {
        if (closed) return
        closed = true
        ready = false
        main.removeCallbacks(frameSender)
        pendingFrameSend = false
        toolJob?.cancel()
        scope.cancel()
        runCatching { mic?.close() }
        mic = null
        runCatching { player?.close() }
        player = null
        runCatching { capture?.stop() }
        capture = null
        runCatching { backend?.close() }
        backend = null
    }

    private companion object {
        const val SPEECH_START_FRESH_MS = 1500L
        const val FRAME_ACTIVE_WINDOW_MS = 8000L
        const val FRAME_IDLE_GAP_MS = 2000L
        const val FRAME_KEEPALIVE_MS = 60_000L
    }
}

internal data class SettleOptions(val minMs: Long, val settleMs: Long, val timeoutMs: Long)

internal val LIVE_SETTLE_NORMAL = SettleOptions(minMs = 80, settleMs = 120, timeoutMs = 450)
// Launching the app drawer or opening an app animates for ~300-600 ms; cap
// no-op actions at 1.2 s instead of waiting almost three seconds.
internal val LIVE_SETTLE_LAUNCH = SettleOptions(minMs = 120, settleMs = 260, timeoutMs = 1200)
