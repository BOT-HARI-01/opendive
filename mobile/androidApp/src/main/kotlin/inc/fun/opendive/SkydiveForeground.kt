package inc.`fun`.opendive

import android.accessibilityservice.AccessibilityService
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.content.res.Configuration
import android.graphics.Rect
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.WindowManager
import android.widget.Toast
import inc.`fun`.opendive.commands.ExecuteResult
import inc.`fun`.opendive.commands.WireCommand
import inc.`fun`.opendive.model.CommandStatus

/**
 * Foreground service for one live provider session. It owns the overlays,
 * gesture/executor state and screen frame counters, and exposes the focused
 * accessibility target to the live tool runner.
 */
class SkydiveForeground : android.app.Service() {
    companion object {
        @Volatile
        var active: SkydiveForeground? = null
            private set
    }

    private val main = Handler(Looper.getMainLooper())
    private val deadline = Runnable { end("Connection timed out") }
    private val sessionLimit = Runnable { end(getString(R.string.pill_timeout), timedOut = true) }
    private val startedAt = SystemClock.elapsedRealtime()
    private lateinit var ax: SkydiveWindows
    private lateinit var screen: Rect
    private var controls: SkydiveOverlays? = null
    private var gesture: SkydiveGesture? = null
    private var executor: CommandExecutor? = null
    private var session: LiveSession? = null
    private var target: SkydiveWindows.Target? = null
    private var targetKey: String? = null
    private var serial = 0L
    private var count = 0
    private var secondStart = 0L
    private var inSecond = 0
    private var peak = 0

    @Volatile
    var generation = -1L
        private set

    @Volatile
    private var sensitiveFocus = false

    private val locked = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = end("Screen locked")
    }

    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == "stop") {
            end()
            stopSelf()
            return START_NOT_STICKY
        }
        if (active != null) return START_NOT_STICKY
        val projection = intent?.getParcelableExtra("projection", Intent::class.java)
        val resultCode = intent?.getIntExtra("resultCode", 0) ?: 0
        val access = SkydiveWindows.instance
        if (access == null || projection == null) {
            stopSelf()
            return START_NOT_STICKY
        }
        val store = ProviderStore(this)
        val selection = store.selected
        val apiKey = selection?.let { store.keyFor(it.provider) }.orEmpty()
        if (selection == null || apiKey.isEmpty()) {
            MainActivity.update(getString(R.string.provider_required))
            stopSelf()
            return START_NOT_STICKY
        }
        ax = access
        ax.dismissEndAlert()
        val manager = getSystemService(NotificationManager::class.java)!!
        manager.createNotificationChannel(
            NotificationChannel("session", getString(R.string.app_name), NotificationManager.IMPORTANCE_LOW),
        )
        val stop = PendingIntent.getService(
            this, 0, Intent(this, javaClass).setAction("stop"), PendingIntent.FLAG_IMMUTABLE,
        )
        val note = Notification.Builder(this, "session")
            .setSmallIcon(R.drawable.notification_cursor)
            .setContentTitle(getString(R.string.session_active))
            .setContentText(getString(R.string.tap_to_stop))
            .setContentIntent(stop)
            .setOngoing(true)
            .build()
        startForeground(
            1,
            note,
            ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE,
        )
        active = this
        registerReceiver(locked, IntentFilter(Intent.ACTION_SCREEN_OFF), RECEIVER_NOT_EXPORTED)
        try {
            screen = ax.getSystemService(WindowManager::class.java)!!.maximumWindowMetrics.bounds
            val overlay = SkydiveOverlays(ax, Timing.ANNOUNCEMENT_MS).also { controls = it }
            val drag = SkydiveGesture(ax, screen, overlay, Timing.HOLD_MS).also { gesture = it }
            executor = CommandExecutor(ax, { controls }, { gesture }, { 1000 to 1000 }, { target })
            MainActivity.update(getString(R.string.connecting))
            StartWidget.refresh(this)
            check(ax.performGlobalAction(AccessibilityService.GLOBAL_ACTION_HOME))
            val live = LiveSession(
                owner = this,
                selection = selection,
                apiKey = apiKey,
                resultCode = resultCode,
                projectionData = projection,
                onDone = { reason -> end(reason) },
            ).also { session = it }
            live.start()
            main.postDelayed(deadline, Timing.HANDSHAKE_MS)
            main.postDelayed(sessionLimit, Timing.CALL_MS)
        } catch (_: Exception) {
            end("Could not start screen sharing. Check app control and try again.")
        }
        return START_NOT_STICKY
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        if (::screen.isInitialized) observe()
    }

    fun currentBounds(): Rect =
        ax.getSystemService(WindowManager::class.java)!!.maximumWindowMetrics.bounds

    fun currentDensity(): Int = resources.displayMetrics.densityDpi

    fun onLiveReady() {
        if (active !== this) return
        main.removeCallbacks(deadline)
        controls?.connected(true)
        MainActivity.update(getString(R.string.listening))
        observe()
    }

    internal fun onLiveFrame(frame: LiveFrame): Boolean {
        if (active !== this || sensitiveFocus) return false
        if ((frame.width > frame.height) != (screen.width() > screen.height())) return false
        count += 1
        if (count == 1) {
            Log.i("Opendive", "First frame ${frame.width}x${frame.height} in ${SystemClock.elapsedRealtime() - startedAt} ms")
        }
        if (frame.stamp - secondStart >= 1000) {
            secondStart = frame.stamp
            inSecond = 0
        }
        peak = maxOf(peak, ++inSecond)
        return true
    }

    private fun keyOf(value: SkydiveWindows.Target?): String? = value?.let {
        "${it.id}|${it.app}|${it.keyboard}|${it.input?.window}|${it.editor?.windowId}"
    }

    fun observe() {
        if (active !== this || !::screen.isInitialized) return
        val bounds = ax.getSystemService(WindowManager::class.java)!!.maximumWindowMetrics.bounds
        val resized = bounds != screen
        sensitiveFocus = runCatching { ax.hasSensitiveFocus() }.getOrDefault(false)
        val next = runCatching { ax.target() }.getOrNull()
        val key = keyOf(next)
        val changed = resized || key != targetKey
        target = next
        if (!changed) return
        targetKey = key
        if (resized) {
            screen.set(bounds)
            session?.resize(bounds)
            generation = if (next == null) -1L else ++serial
            gesture?.cancel()
            executor?.reset()
        } else if (next == null) {
            generation = -1L
            executor?.reset()
            gesture?.cancel()
        } else {
            generation = ++serial
            gesture?.cancel()
        }
        controls?.targetChanged(next != null)
    }

    /** Real user touch, speech or a model cancellation interrupts the batch. */
    fun userTouch() {
        if (active !== this) return
        if (gesture?.dispatchingGesture == true) return
        interruptInput()
    }

    fun interruptInput() {
        if (active !== this) return
        invalidateInput()
        session?.interrupt()
    }

    fun abortInput() {
        if (active !== this) return
        invalidateInput()
        session?.interrupt()
    }

    private fun invalidateInput() {
        generation = ++serial
        gesture?.cancel()
        executor?.reset()
    }

    fun label(text: String) {
        controls?.announce(text)
    }

    internal fun debugSendText(text: String): Boolean = session?.sendText(text) == true

    fun controls(query: String = "", limit: Int = 12): List<SkydiveWindows.Control> =
        if (active === this) runCatching { ax.controls(query, limit) }.getOrDefault(emptyList()) else emptyList()

    fun findControl(name: String): SkydiveWindows.Control? =
        if (active === this) runCatching { ax.findControl(name) }.getOrNull() else null

    fun runningPackages(): Set<String> = runCatching {
        ax.windows.mapNotNull { window -> window.root?.packageName?.toString() }.toSet()
    }.getOrDefault(emptySet())

    suspend fun runCommand(command: WireCommand, id: String): ExecuteResult {
        if (active !== this) return failed("inactive")
        observe()
        val fresh = runCatching { ax.target() }.getOrNull() ?: return failed("no_target")
        target = fresh
        if (command.type == "computer.press" || command.type == "computer.text" ||
            command.type == "computer.hotkey"
        ) controls?.dismissGreeting()
        val runner = executor ?: return failed("inactive")
        return runner.execute(command, id, 0L)
    }

    fun end(reason: String? = null, timedOut: Boolean = false) {
        if (active !== this) return
        active = null
        main.removeCallbacksAndMessages(null)
        ax.clearBinding()
        generation = -1
        gesture?.cancel()
        executor?.reset()
        runCatching { unregisterReceiver(locked) }
        val live = session
        session = null
        runCatching { live?.close() }
        val pillShown = try {
            timedOut && reason != null && controls?.showEndPill(reason) == true
        } catch (e: RuntimeException) {
            Log.w("Opendive", "Could not show timeout message", e)
            false
        }
        if (!pillShown) controls?.close()
        controls = null
        gesture = null
        executor = null
        target = null
        targetKey = null
        sensitiveFocus = false
        StartWidget.refresh(this)
        if (reason == null && count > 0) StartWidget.sessionCompleted(this)
        MainActivity.update(reason.orEmpty())
        val message = reason ?: "Session ended"
        if (reason != null && !pillShown) {
            Toast.makeText(this, reason, Toast.LENGTH_SHORT).show()
        }
        Log.i("Opendive", "$message · $count usable frames · peak $peak in one second")
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        end()
        super.onDestroy()
    }

    private fun failed(code: String) = ExecuteResult(CommandStatus.FAILED, code)
}
