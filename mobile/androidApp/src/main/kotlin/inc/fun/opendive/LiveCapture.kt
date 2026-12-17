package inc.`fun`.opendive

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.graphics.Rect
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.ImageReader
import android.media.MediaRecorder
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Handler
import android.os.HandlerThread
import android.os.SystemClock
import android.util.Log
import android.view.Surface
import inc.`fun`.opendive.voice.LiveAudioGate
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.roundToInt

internal class LiveFrame(
    val jpeg: ByteArray,
    val width: Int,
    val height: Int,
    val stamp: Long,
    val fingerprint: Long,
    val thumb: GrayThumb?,
)

/**
 * MediaProjection to scaled JPEG at most once per second. VirtualDisplay
 * renders straight into an ImageReader, so no WebRTC or H.264 encoder is needed.
 */
internal class LiveScreenCapture(
    private val context: Context,
    private val resultCode: Int,
    private val permissionData: Intent,
    private val listener: Listener,
) {
    interface Listener {
        fun onFrame(frame: LiveFrame)
        fun onStopped(reason: String)
        fun onError(message: String)
    }

    private val thread = HandlerThread("Opendive capture").apply { start() }
    private val handler = Handler(thread.looper)
    private val lock = Any()
    private var projection: MediaProjection? = null
    private var display: VirtualDisplay? = null
    private var reader: ImageReader? = null
    private var surface: Surface? = null
    private var targetWidth = 0
    private var targetHeight = 0
    private var lastEmit = 0L
    private var pendingDrain = false
    private val stopped = AtomicBoolean(false)

    private val drainRunnable = Runnable {
        pendingDrain = false
        reader?.let { drain(it) }
    }

    private val projectionCallback = object : MediaProjection.Callback() {
        override fun onStop() {
            if (!stopped.get()) listener.onStopped("Screen sharing stopped")
        }
    }

    fun start(bounds: Rect, densityDpi: Int) {
        val size = captureSize(bounds)
        targetWidth = size.first
        targetHeight = size.second
        handler.post {
            if (stopped.get()) return@post
            try {
                val manager = context.getSystemService(MediaProjectionManager::class.java)
                val result = manager?.getMediaProjection(resultCode, permissionData)
                if (result == null) {
                    listener.onError("Screen sharing was not granted")
                    return@post
                }
                projection = result
                result.registerCallback(projectionCallback, handler)
                showDisplay(result, bounds, densityDpi)
            } catch (_: Exception) {
                listener.onError("Screen capture failed")
            }
        }
    }

    fun resize(bounds: Rect, densityDpi: Int) {
        val size = captureSize(bounds)
        targetWidth = size.first
        targetHeight = size.second
        handler.post {
            if (stopped.get()) return@post
            val result = projection ?: return@post
            try {
                releaseDisplay()
                showDisplay(result, bounds, densityDpi)
            } catch (_: Exception) {
                listener.onError("Screen capture failed")
            }
        }
    }

    private fun captureSize(bounds: Rect): Pair<Int, Int> {
        val w = bounds.width().coerceAtLeast(1)
        val h = bounds.height().coerceAtLeast(1)
        val longest = maxOf(w, h)
        val scale = if (longest > MAX_LONG_EDGE) MAX_LONG_EDGE.toFloat() / longest else 1f
        return maxOf(2, (w * scale).roundToInt()) to maxOf(2, (h * scale).roundToInt())
    }

    private fun showDisplay(result: MediaProjection, bounds: Rect, densityDpi: Int) {
        if (stopped.get()) return
        val w = targetWidth
        val h = targetHeight
        val imageReader = ImageReader.newInstance(w, h, PixelFormat.RGBA_8888, 2)
        val imageSurface = imageReader.surface
        reader = imageReader
        surface = imageSurface
        imageReader.setOnImageAvailableListener({ source -> onImageAvailable(source) }, handler)
        display = result.createVirtualDisplay(
            "Opendive live",
            w,
            h,
            densityDpi.coerceAtLeast(1),
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
            imageSurface,
            null,
            handler,
        )
        lastEmit = 0L
    }

    private fun onImageAvailable(source: ImageReader) {
        if (stopped.get() || source !== reader) return
        val now = SystemClock.uptimeMillis()
        val wait = FRAME_INTERVAL_MS - (now - lastEmit)
        if (wait > 0) {
            if (!pendingDrain) {
                pendingDrain = true
                handler.postDelayed(drainRunnable, wait.coerceAtLeast(1))
            }
        } else {
            drain(source)
        }
    }

    private fun drain(source: ImageReader) {
        if (stopped.get() || source !== reader) return
        val now = SystemClock.uptimeMillis()
        val wait = FRAME_INTERVAL_MS - (now - lastEmit)
        if (wait > 0) {
            if (!pendingDrain) {
                pendingDrain = true
                handler.postDelayed(drainRunnable, wait.coerceAtLeast(1))
            }
            return
        }
        val image = try {
            source.acquireLatestImage()
        } catch (_: IllegalStateException) {
            null
        } ?: return
        try {
            val width = image.width
            val height = image.height
            val plane = image.planes[0]
            val buffer = plane.buffer
            val pixelStride = plane.pixelStride
            val rowStride = plane.rowStride
            val rowBytes = width * 4
            if (pixelStride != 4 || rowStride < rowBytes) return
            val packed = ByteArray(rowBytes * height)
            val copy = buffer.duplicate()
            val base = copy.position()
            for (row in 0 until height) {
                copy.position(base + row * rowStride)
                copy.get(packed, row * rowBytes, rowBytes)
            }
            val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
            try {
                bitmap.copyPixelsFromBuffer(ByteBuffer.wrap(packed))
                val output = ByteArrayOutputStream(128 * 1024)
                if (!bitmap.compress(Bitmap.CompressFormat.JPEG, JPEG_QUALITY, output)) return
                val bytes = output.toByteArray()
                if (bytes.isEmpty()) return
                val frameThumb = try {
                    grayThumb(bitmap)
                } catch (_: Exception) {
                    null
                }
                lastEmit = SystemClock.uptimeMillis()
                listener.onFrame(LiveFrame(bytes, width, height, lastEmit, fingerprint(bytes), frameThumb))
            } finally {
                bitmap.recycle()
            }
        } catch (_: Exception) {
            Log.w("Opendive", "Live frame encoding failed")
        } finally {
            image.close()
        }
    }

    private fun grayThumb(source: Bitmap): GrayThumb? {
        if (source.width <= 0 || source.height <= 0) return null
        val width = ScreenDiff.THUMB_WIDTH
        val height = maxOf(1, (source.height.toDouble() * width / source.width).roundToInt())
        val scaled = if (source.width == width && source.height == height) {
            source
        } else {
            Bitmap.createScaledBitmap(source, width, height, true)
        }
        try {
            val pixels = IntArray(width * height)
            scaled.getPixels(pixels, 0, width, 0, 0, width, height)
            val gray = ByteArray(pixels.size)
            for (i in pixels.indices) {
                val color = pixels[i]
                val r = (color shr 16) and 0xff
                val g = (color shr 8) and 0xff
                val b = color and 0xff
                gray[i] = (0.114 * r + 0.587 * g + 0.299 * b).roundToInt().toByte()
            }
            return GrayThumb(width, height, gray)
        } finally {
            if (scaled !== source) scaled.recycle()
        }
    }

    private fun fingerprint(bytes: ByteArray): Long {
        var hash = -0x340d631b7bdddcdbL
        for (byte in bytes) {
            hash = hash xor (byte.toLong() and 0xff)
            hash *= 0x100000001b3L
        }
        return hash
    }

    private fun releaseDisplay() {
        pendingDrain = false
        handler.removeCallbacks(drainRunnable)
        reader?.setOnImageAvailableListener(null, null)
        display?.release()
        display = null
        reader?.close()
        reader = null
        surface?.release()
        surface = null
    }

    private fun releaseInternal() {
        releaseDisplay()
        val mp = projection
        projection = null
        if (mp != null) {
            runCatching { mp.unregisterCallback(projectionCallback) }
            runCatching { mp.stop() }
        }
    }

    fun stop() {
        if (!stopped.compareAndSet(false, true)) return
        val done = CountDownLatch(1)
        handler.post {
            try {
                releaseInternal()
            } finally {
                done.countDown()
            }
        }
        done.await(1200, TimeUnit.MILLISECONDS)
        thread.quitSafely()
    }

    private companion object {
        const val MAX_LONG_EDGE = 1280
        // Capture locally at the desktop's 4 FPS so settle waits and change
        // checks get fresh frames quickly; the backend stream still paces
        // outbound frames at maxFps.
        const val FRAME_INTERVAL_MS = 250L
        const val JPEG_QUALITY = 72
    }
}

/** Microphone PCM16 capture at the provider rate, gated around speech. */
internal class LiveMic(
    private val context: Context,
    private val sampleRate: Int,
    private val onPcm: (ByteArray) -> Unit,
    private val onError: (String) -> Unit,
) : AutoCloseable {
    private val frameBytes = ((sampleRate * 20) / 1000).coerceAtLeast(1) * 2
    private val gate = LiveAudioGate(sampleRate = sampleRate)
    private val running = AtomicBoolean(false)
    private var record: AudioRecord? = null
    private var thread: Thread? = null

    @SuppressLint("MissingPermission")
    fun start() {
        if (!running.compareAndSet(false, true)) return
        if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            running.set(false)
            onError("Microphone permission is required")
            return
        }
        try {
            val minimum = AudioRecord.getMinBufferSize(
                sampleRate,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
            )
            if (minimum <= 0) {
                running.set(false)
                onError("Microphone is unavailable")
                return
            }
            val recorder = AudioRecord.Builder()
                .setAudioSource(MediaRecorder.AudioSource.VOICE_COMMUNICATION)
                .setAudioFormat(
                    AudioFormat.Builder()
                        .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                        .setSampleRate(sampleRate)
                        .setChannelMask(AudioFormat.CHANNEL_IN_MONO)
                        .build(),
                )
                .setBufferSizeInBytes(maxOf(minimum, frameBytes * 4))
                .build()
            if (recorder.state != AudioRecord.STATE_INITIALIZED) {
                recorder.release()
                running.set(false)
                onError("Microphone is unavailable")
                return
            }
            record = recorder
            recorder.startRecording()
            thread = Thread({ readLoop(recorder) }, "Opendive mic").apply {
                isDaemon = true
                start()
            }
        } catch (_: SecurityException) {
            running.set(false)
            onError("Microphone permission is required")
        } catch (_: Exception) {
            running.set(false)
            onError("Microphone is unavailable")
        }
    }

    private fun readLoop(recorder: AudioRecord) {
        val buffer = ByteArray(frameBytes)
        var wasSpeaking = false
        try {
            while (running.get()) {
                val read = recorder.read(buffer, 0, frameBytes)
                if (read < 0) break
                if (read == 0) continue
                val chunk = if (read == buffer.size) buffer.copyOf() else buffer.copyOf(read)
                val gated = gate.push(chunk)
                val speaking = gate.speaking
                if (speaking != wasSpeaking) {
                    wasSpeaking = speaking
                    Log.i("Opendive", if (speaking) "Mic gate open" else "Mic gate close")
                }
                if (gated.isNotEmpty() && running.get()) onPcm(gated)
            }
        } catch (_: Exception) {
            if (running.get()) onError("Microphone stopped")
        }
    }

    override fun close() {
        if (!running.compareAndSet(true, false)) return
        val recorder = record
        record = null
        runCatching { recorder?.stop() }
        runCatching { thread?.join(600) }
        runCatching { recorder?.release() }
        thread = null
    }
}

/** Streaming PCM16 playback for Gemini Live model audio. */
internal class LiveAudioPlayer : AutoCloseable {
    private data class Chunk(val pcm: ByteArray, val sampleRate: Int)

    private val queue = LinkedBlockingQueue<Chunk>()
    private val lock = Any()
    private val running = AtomicBoolean(true)
    private var track: AudioTrack? = null
    private var trackRate = 0
    private val thread = Thread({ loop() }, "Opendive audio").apply {
        isDaemon = true
        start()
    }

    fun enqueue(pcm: ByteArray, sampleRate: Int) {
        if (!running.get() || pcm.isEmpty() || sampleRate <= 0) return
        queue.offer(Chunk(pcm, sampleRate))
    }

    fun flush() {
        queue.clear()
        synchronized(lock) {
            track?.let {
                runCatching { it.pause() }
                runCatching { it.flush() }
            }
        }
    }

    private fun loop() {
        try {
            while (running.get()) {
                val chunk = try {
                    queue.take()
                } catch (_: InterruptedException) {
                    if (!running.get()) break
                    continue
                }
                if (!running.get()) break
                val audio = ensureTrack(chunk.sampleRate) ?: continue
                if (audio.playState != AudioTrack.PLAYSTATE_PLAYING) {
                    runCatching { audio.play() }
                }
                var offset = 0
                while (offset < chunk.pcm.size && running.get()) {
                    val written = audio.write(chunk.pcm, offset, chunk.pcm.size - offset, AudioTrack.WRITE_BLOCKING)
                    if (written <= 0) break
                    offset += written
                }
            }
        } catch (_: Exception) {
            Log.w("Opendive", "Audio playback stopped")
        }
    }

    private fun ensureTrack(rate: Int): AudioTrack? {
        synchronized(lock) {
            val current = track
            if (current != null && trackRate == rate) return current
            current?.let { runCatching { it.pause() }; runCatching { it.flush() }; runCatching { it.release() } }
            track = null
            trackRate = 0
        }
        val minimum = AudioTrack.getMinBufferSize(rate, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
        if (minimum <= 0) return null
        val audio = try {
            AudioTrack.Builder()
                .setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_ASSISTANT)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build(),
                )
                .setAudioFormat(
                    AudioFormat.Builder()
                        .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                        .setSampleRate(rate)
                        .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                        .build(),
                )
                .setBufferSizeInBytes(maxOf(minimum, rate * 2 * 40 / 1000))
                .setTransferMode(AudioTrack.MODE_STREAM)
                .build()
        } catch (_: Exception) {
            return null
        }
        if (audio.state != AudioTrack.STATE_INITIALIZED) {
            audio.release()
            return null
        }
        synchronized(lock) {
            if (!running.get()) {
                audio.release()
                return null
            }
            track = audio
            trackRate = rate
        }
        return audio
    }

    override fun close() {
        if (!running.compareAndSet(true, false)) return
        queue.clear()
        thread.interrupt()
        runCatching { thread.join(800) }
        synchronized(lock) {
            track?.let {
                runCatching { it.pause() }
                runCatching { it.flush() }
                runCatching { it.release() }
            }
            track = null
            trackRate = 0
        }
    }
}
