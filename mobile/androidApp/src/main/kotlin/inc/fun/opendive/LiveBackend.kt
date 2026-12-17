package inc.`fun`.opendive

import android.util.Base64
import android.util.Log
import inc.`fun`.opendive.live.LiveProvider
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import java.net.URLEncoder
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

internal data class LiveTool(
    val name: String,
    val description: String,
    val parameters: JSONObject,
)

internal data class LiveToolCall(
    val id: String,
    val name: String,
    val args: JSONObject,
)

internal sealed interface LiveEvent {
    data object Ready : LiveEvent
    data object SpeechStart : LiveEvent
    data object SpeechEnd : LiveEvent
    data class UserTranscript(val text: String, val final: Boolean) : LiveEvent
    data class AgentText(val text: String, val final: Boolean) : LiveEvent
    class AgentAudio(val pcm: ByteArray, val sampleRate: Int) : LiveEvent
    data class ToolCall(val calls: List<LiveToolCall>) : LiveEvent
    data class ToolCancel(val ids: List<String>) : LiveEvent
    data object Interrupted : LiveEvent
    data object TurnComplete : LiveEvent
    data class Closed(val reason: String?) : LiveEvent
    data class Error(val message: String) : LiveEvent
}

internal data class LiveOptions(
    val apiKey: String,
    val model: String,
    val prompt: String,
    val tools: List<LiveTool>,
    val resumeHandle: String? = null,
    val onResumeHandle: (String) -> Unit = {},
)

internal interface LiveBackend : AutoCloseable {
    val provider: LiveProvider
    val model: String
    val audioRate: Int
    val maxFps: Int get() = 1

    fun sendAudio(pcm: ByteArray)
    fun sendFrame(jpeg: ByteArray)
    fun sendText(text: String)
    fun sendToolResult(callId: String, name: String, output: String, frame: ByteArray? = null)
}

private val liveClient: OkHttpClient by lazy {
    OkHttpClient.Builder()
        .connectTimeout(12, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .pingInterval(20, TimeUnit.SECONDS)
        .build()
}

private val callSequence = AtomicLong(0)

private fun nextCallId(): String =
    "call_${System.currentTimeMillis().toString(36)}_${callSequence.incrementAndGet()}"

private fun parseArgs(value: Any?): JSONObject = when (value) {
    is JSONObject -> value
    is String -> runCatching { JSONObject(value) }.getOrNull() ?: JSONObject()
    else -> JSONObject()
}

private fun base64(bytes: ByteArray): String = Base64.encodeToString(bytes, Base64.NO_WRAP)

internal abstract class BaseLiveBackend(
    url: String,
    protected val opts: LiveOptions,
    headers: Map<String, String>,
    override val audioRate: Int,
    private val listener: (LiveEvent) -> Unit,
) : LiveBackend {
    override val model: String get() = opts.model

    private val lock = Any()
    private val queue = ArrayDeque<String>()
    private val seenShapes = HashSet<String>()
    private var opened = false
    @Volatile
    private var closed = false
    private val socket: WebSocket

    init {
        val builder = Request.Builder().url(url)
        for ((key, value) in headers) builder.header(key, value)
        Log.i("Opendive", "Socket connect start (${opts.model})")
        socket = liveClient.newWebSocket(
            builder.build(),
            object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    Log.i("Opendive", "Socket open (${opts.model}) http=${response.code}")
                    synchronized(lock) {
                        if (closed) {
                            webSocket.close(1000, "Closed")
                            return
                        }
                        opened = true
                        try {
                            val setup = setupMessage().toString()
                            val sent = webSocket.send(setup)
                            Log.i("Opendive", "Socket setup sent=$sent bytes=${setup.length}")
                        } catch (e: Exception) {
                            Log.w("Opendive", "Socket setup failed ${e.javaClass.simpleName}")
                            webSocket.close(1000, "Setup failed")
                            return
                        }
                        for (queued in queue) webSocket.send(queued)
                        queue.clear()
                    }
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    if (closed) return
                    try {
                        val msg = JSONObject(text)
                        logShape(msg)
                        handle(msg)
                    } catch (_: Exception) {
                        Log.w("Opendive", "Live message parse failed")
                        emit(LiveEvent.Error("Invalid provider message"))
                    }
                }

                override fun onMessage(webSocket: WebSocket, bytes: okio.ByteString) {
                    if (closed) return
                    try {
                        val msg = JSONObject(bytes.utf8())
                        logShape(msg)
                        handle(msg)
                    } catch (_: Exception) {
                        Log.w("Opendive", "Live binary message parse failed")
                    }
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    Log.w("Opendive", "Socket failure (${opts.model}) ${t.javaClass.simpleName} http=${response?.code ?: 0}")
                    if (closed) return
                    val detail = t.message?.takeIf { it.isNotBlank() }?.let { redact(it) }?.take(240)
                    emit(LiveEvent.Error(if (detail != null) "Connection failed: $detail" else "Connection failed"))
                    closeFromNetwork("Connection failed")
                }

                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    Log.i("Opendive", "Socket closing code=$code")
                    webSocket.close(1000, null)
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    Log.i("Opendive", "Socket closed code=$code")
                    closeFromNetwork(reason.ifBlank { "Connection closed" })
                }
            },
        )
    }

    protected abstract fun setupMessage(): JSONObject
    protected abstract fun handle(msg: JSONObject)

    protected fun emit(event: LiveEvent) {
        try {
            listener(event)
        } catch (_: Exception) {
            // Listener failures must never break the socket reader.
        }
    }

    protected fun redact(message: String): String {
        val key = opts.apiKey
        return if (key.isBlank()) message else message.replace(key, "[redacted]")
    }

    protected fun sendJson(obj: JSONObject) = sendRaw(obj.toString())

    private fun sendRaw(text: String) {
        synchronized(lock) {
            if (closed) return
            if (opened) socket.send(text) else queue.addLast(text)
        }
    }

    private fun closeFromNetwork(reason: String) {
        synchronized(lock) {
            if (closed) return
            closed = true
            queue.clear()
        }
        emit(LiveEvent.Closed(reason))
    }

    protected fun incomingClosed(): Boolean = closed

    /** Log each distinct message shape once (no content or secrets). */
    private fun logShape(msg: JSONObject) {
        val content = msg.optJSONObject("serverContent")
        val shape = buildString {
            append(msg.keys().asSequence().joinToString(","))
            if (content != null) {
                append('|')
                append(content.keys().asSequence().joinToString(","))
            }
        }
        if (seenShapes.size < 64 && seenShapes.add(shape)) {
            Log.i("Opendive", "Live recv shape=$shape bytes=${msg.toString().length}")
        }
    }

    override fun sendAudio(pcm: ByteArray) {
        if (pcm.isEmpty()) return
        sendAudioImpl(pcm)
    }

    override fun sendFrame(jpeg: ByteArray) {
        if (jpeg.isEmpty()) return
        sendFrameImpl(jpeg)
    }

    override fun sendText(text: String) {
        if (text.isBlank()) return
        sendTextImpl(text)
    }

    override fun sendToolResult(callId: String, name: String, output: String, frame: ByteArray?) {
        sendToolResultImpl(callId, name, output, frame)
    }

    protected abstract fun sendAudioImpl(pcm: ByteArray)
    protected abstract fun sendFrameImpl(jpeg: ByteArray)
    protected abstract fun sendTextImpl(text: String)
    protected abstract fun sendToolResultImpl(callId: String, name: String, output: String, frame: ByteArray?)

    override fun close() {
        synchronized(lock) {
            if (closed) return
            closed = true
            queue.clear()
        }
        runCatching { socket.close(1000, "Session ended") }
    }
}

internal class GeminiLiveBackend(
    opts: LiveOptions,
    listener: (LiveEvent) -> Unit,
) : BaseLiveBackend(
    url = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=" +
        URLEncoder.encode(opts.apiKey, "UTF-8"),
    opts = opts,
    headers = emptyMap(),
    audioRate = 16000,
    listener = listener,
) {
    override val provider = LiveProvider.GEMINI

    override fun setupMessage(): JSONObject {
        val declarations = JSONArray()
        for (tool in opts.tools) {
            declarations.put(
                JSONObject()
                    .put("name", tool.name)
                    .put("description", tool.description)
                    .put("parametersJsonSchema", tool.parameters)
                    .put("behavior", "NON_BLOCKING"),
            )
        }
        val setup = JSONObject()
            .put("model", "models/${opts.model}")
            .put("generationConfig", JSONObject().put("responseModalities", JSONArray().put("AUDIO")))
            .put("systemInstruction", JSONObject().put("parts", JSONArray().put(JSONObject().put("text", opts.prompt))))
            .put("inputAudioTranscription", JSONObject())
            .put("outputAudioTranscription", JSONObject())
            .put(
                "realtimeInputConfig",
                JSONObject().put("automaticActivityDetection", JSONObject().put("silenceDurationMs", 260)),
            )
            .put("contextWindowCompression", JSONObject().put("slidingWindow", JSONObject()))
            .put("tools", JSONArray().put(JSONObject().put("functionDeclarations", declarations)))
        val resume = opts.resumeHandle?.takeIf { it.isNotBlank() }
        setup.put("sessionResumption", if (resume != null) JSONObject().put("handle", resume) else JSONObject())
        return JSONObject().put("setup", setup)
    }

    override fun handle(msg: JSONObject) {
        if (msg.has("setupComplete")) {
            emit(LiveEvent.Ready)
            return
        }
        if (msg.has("error")) {
            val error = msg.optJSONObject("error")
            val message = error?.optString("message")?.takeIf { it.isNotBlank() }
                ?: msg.optString("error").takeIf { it.isNotBlank() }
                ?: "Gemini Live error"
            emit(LiveEvent.Error(redact(message).take(300)))
            return
        }
        val resume = msg.optJSONObject("sessionResumptionUpdate")
        if (resume != null) {
            val handle = resume.optString("newHandle")
            if (handle.isNotBlank() && resume.optBoolean("resumable", true)) opts.onResumeHandle(handle)
        }
        when (msg.optJSONObject("voiceActivity")?.optString("type")) {
            "ACTIVITY_START" -> emit(LiveEvent.SpeechStart)
            "ACTIVITY_END" -> emit(LiveEvent.SpeechEnd)
        }
        val calls = msg.optJSONObject("toolCall")?.optJSONArray("functionCalls")
        if (calls != null && calls.length() > 0) {
            val parsed = ArrayList<LiveToolCall>()
            for (i in 0 until calls.length()) {
                val call = calls.optJSONObject(i) ?: continue
                val name = call.optString("name")
                if (name.isBlank()) continue
                val id = call.optString("id").ifBlank { call.optString("callId") }.ifBlank { nextCallId() }
                parsed.add(LiveToolCall(id, name, parseArgs(call.opt("args"))))
            }
            if (parsed.isNotEmpty()) emit(LiveEvent.ToolCall(parsed))
        }
        val cancelled = msg.optJSONObject("toolCallCancellation")?.optJSONArray("ids")
        if (cancelled != null && cancelled.length() > 0) {
            val ids = ArrayList<String>(cancelled.length())
            for (i in 0 until cancelled.length()) ids.add(cancelled.optString(i))
            if (ids.isNotEmpty()) emit(LiveEvent.ToolCancel(ids))
        }
        val content = msg.optJSONObject("serverContent") ?: return
        if (content.optBoolean("interrupted", false)) {
            emit(LiveEvent.Interrupted)
            return
        }
        val input = content.optJSONObject("inputTranscription")
        val inputText = input?.optString("text").orEmpty()
        if (inputText.isNotEmpty()) {
            val finished = input?.optBoolean("finished", false) == true || content.optBoolean("turnComplete", false)
            emit(LiveEvent.UserTranscript(inputText, finished))
        }
        val output = content.optJSONObject("outputTranscription")
        val outputText = output?.optString("text").orEmpty()
        if (outputText.isNotEmpty()) emit(LiveEvent.AgentText(outputText, false))
        val parts = content.optJSONObject("modelTurn")?.optJSONArray("parts")
        if (parts != null) {
            for (i in 0 until parts.length()) {
                val part = parts.optJSONObject(i) ?: continue
                if (part.optBoolean("thought", false)) continue
                val inline = part.optJSONObject("inlineData") ?: part.optJSONObject("inline_data")
                if (inline != null) {
                    val mime = inline.optString("mimeType").ifBlank { inline.optString("mime_type") }
                    if (mime.startsWith("audio/pcm")) {
                        val data = inline.optString("data")
                        if (data.isNotEmpty()) {
                            val pcm = runCatching { Base64.decode(data, Base64.DEFAULT) }.getOrNull()
                            if (pcm != null && pcm.isNotEmpty()) {
                                val rate = Regex("rate=(\\d+)").find(mime)?.groupValues?.get(1)?.toIntOrNull() ?: 24000
                                emit(LiveEvent.AgentAudio(pcm, rate))
                            }
                        }
                    }
                } else {
                    val text = part.optString("text")
                    if (text.isNotEmpty()) emit(LiveEvent.AgentText(text, false))
                }
            }
        }
        if (content.optBoolean("turnComplete", false)) {
            emit(LiveEvent.AgentText("", true))
            emit(LiveEvent.TurnComplete)
        }
    }

    override fun sendAudioImpl(pcm: ByteArray) {
        sendJson(
            JSONObject().put(
                "realtimeInput",
                JSONObject().put(
                    "audio",
                    JSONObject()
                        .put("mimeType", "audio/pcm;rate=$audioRate")
                        .put("data", base64(pcm)),
                ),
            ),
        )
    }

    override fun sendFrameImpl(jpeg: ByteArray) {
        sendJson(
            JSONObject().put(
                "realtimeInput",
                JSONObject().put(
                    "video",
                    JSONObject().put("mimeType", "image/jpeg").put("data", base64(jpeg)),
                ),
            ),
        )
    }

    override fun sendTextImpl(text: String) {
        sendJson(
            JSONObject().put(
                "clientContent",
                JSONObject()
                    .put(
                        "turns",
                        JSONArray().put(
                            JSONObject().put("role", "user").put(
                                "parts",
                                JSONArray().put(JSONObject().put("text", text)),
                            ),
                        ),
                    )
                    .put("turnComplete", true),
            ),
        )
    }

    override fun sendToolResultImpl(callId: String, name: String, output: String, frame: ByteArray?) {
        val entry = JSONObject()
            .put("id", callId)
            .put("name", name)
            .put("response", JSONObject().put("output", output))
        if (frame != null && frame.isNotEmpty()) {
            entry.put(
                "parts",
                JSONArray().put(
                    JSONObject().put(
                        "inlineData",
                        JSONObject().put("mimeType", "image/jpeg").put("data", base64(frame)),
                    ),
                ),
            )
        }
        sendJson(JSONObject().put("toolResponse", JSONObject().put("functionResponses", JSONArray().put(entry))))
    }
}

internal class OpenAiLiveBackend(
    opts: LiveOptions,
    listener: (LiveEvent) -> Unit,
) : BaseLiveBackend(
    url = "wss://api.openai.com/v1/realtime?model=" + URLEncoder.encode(opts.model, "UTF-8"),
    opts = opts,
    headers = mapOf("Authorization" to "Bearer ${opts.apiKey}"),
    audioRate = 24000,
    listener = listener,
) {
    override val provider = LiveProvider.OPENAI

    override fun setupMessage(): JSONObject {
        val tools = JSONArray()
        for (tool in opts.tools) {
            tools.put(
                JSONObject()
                    .put("type", "function")
                    .put("name", tool.name)
                    .put("description", tool.description)
                    .put("parameters", tool.parameters),
            )
        }
        val session = JSONObject()
            .put("type", "realtime")
            .put("output_modalities", JSONArray().put("text"))
            .put("instructions", opts.prompt)
            .put("tools", tools)
            .put(
                "audio",
                JSONObject().put(
                    "input",
                    JSONObject()
                        .put("format", JSONObject().put("type", "audio/pcm").put("rate", audioRate))
                        .put(
                            "turn_detection",
                            JSONObject()
                                .put("type", "server_vad")
                                .put("silence_duration_ms", 270)
                                .put("prefix_padding_ms", 300)
                                .put("create_response", true)
                                .put("interrupt_response", true),
                        ),
                ),
            )
        return JSONObject().put("type", "session.update").put("session", session)
    }

    override fun handle(msg: JSONObject) {
        when (msg.optString("type")) {
            "session.created" -> Unit
            "session.updated" -> emit(LiveEvent.Ready)
            "input_audio_buffer.speech_started" -> emit(LiveEvent.SpeechStart)
            "input_audio_buffer.speech_stopped" -> emit(LiveEvent.SpeechEnd)
            "conversation.item.input_audio_transcription.completed" -> {
                val transcript = msg.optString("transcript").trim()
                if (transcript.isNotEmpty()) emit(LiveEvent.UserTranscript(transcript, true))
            }
            "response.output_text.delta", "response.output_audio_transcript.delta" -> {
                val delta = msg.optString("delta")
                if (delta.isNotEmpty()) emit(LiveEvent.AgentText(delta, false))
            }
            "response.done" -> {
                val output = msg.optJSONObject("response")?.optJSONArray("output")
                val calls = ArrayList<LiveToolCall>()
                if (output != null) {
                    for (i in 0 until output.length()) {
                        val item = output.optJSONObject(i) ?: continue
                        if (item.optString("type") != "function_call") continue
                        val name = item.optString("name")
                        if (name.isBlank()) continue
                        val id = item.optString("call_id").ifBlank { item.optString("id") }.ifBlank { nextCallId() }
                        val args = parseArgs(item.opt("arguments"))
                        calls.add(LiveToolCall(id, name, args))
                    }
                }
                emit(LiveEvent.AgentText("", true))
                if (calls.isNotEmpty()) emit(LiveEvent.ToolCall(calls)) else emit(LiveEvent.TurnComplete)
            }
            "error" -> {
                val error = msg.optJSONObject("error")
                val message = error?.optString("message")?.takeIf { it.isNotBlank() } ?: "Realtime error"
                emit(LiveEvent.Error(redact(message).take(300)))
            }
        }
    }

    override fun sendAudioImpl(pcm: ByteArray) {
        sendJson(
            JSONObject()
                .put("type", "input_audio_buffer.append")
                .put("audio", base64(pcm)),
        )
    }

    override fun sendFrameImpl(jpeg: ByteArray) {
        sendJson(
            JSONObject().put("type", "conversation.item.create").put(
                "item",
                JSONObject()
                    .put("type", "message")
                    .put("role", "user")
                    .put(
                        "content",
                        JSONArray().put(
                            JSONObject()
                                .put("type", "input_image")
                                .put("image_url", "data:image/jpeg;base64,${base64(jpeg)}"),
                        ),
                    ),
            ),
        )
    }

    override fun sendTextImpl(text: String) {
        sendJson(
            JSONObject().put("type", "conversation.item.create").put(
                "item",
                JSONObject()
                    .put("type", "message")
                    .put("role", "user")
                    .put(
                        "content",
                        JSONArray().put(JSONObject().put("type", "input_text").put("text", text)),
                    ),
            ),
        )
        sendJson(JSONObject().put("type", "response.create"))
    }

    override fun sendToolResultImpl(callId: String, name: String, output: String, frame: ByteArray?) {
        if (frame != null && frame.isNotEmpty()) sendFrameImpl(frame)
        sendJson(
            JSONObject().put("type", "conversation.item.create").put(
                "item",
                JSONObject()
                    .put("type", "function_call_output")
                    .put("call_id", callId)
                    .put("output", output),
            ),
        )
        sendJson(JSONObject().put("type", "response.create"))
    }
}

internal fun createLiveBackend(
    provider: LiveProvider,
    opts: LiveOptions,
    listener: (LiveEvent) -> Unit,
): LiveBackend = when (provider) {
    LiveProvider.GEMINI -> GeminiLiveBackend(opts, listener)
    LiveProvider.OPENAI -> OpenAiLiveBackend(opts, listener)
}
