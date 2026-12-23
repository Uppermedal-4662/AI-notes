package __PACKAGE_NAME__

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/**
 * Android 10+ (API 29+) OS-level capture foreground service for AutoNotes.
 * Captures 1 fps board frames via MediaProjection + ImageReader and 16 kHz mono
 * playback audio via AudioPlaybackCaptureConfiguration without DRM bypass.
 */
class AutoNotesCaptureService : Service() {

  companion object {
    const val CHANNEL_ID = "autonotes_capture_channel"
    const val NOTIFICATION_ID = 4102
    const val EXTRA_RESULT_CODE = "result_code"
    const val EXTRA_RESULT_DATA = "result_data"
    const val EXTRA_SESSION_DIR = "session_dir"
    const val EXTRA_CHUNK_SECONDS = "chunk_seconds"
    const val SAMPLE_RATE = 16000
  }

  private val running = AtomicBoolean(false)
  private val pauseVideo = AtomicBoolean(false)
  private val pauseAudio = AtomicBoolean(false)
  private val framesSaved = AtomicLong(0)
  private val audioChunksSaved = AtomicLong(0)

  private var mediaProjection: MediaProjection? = null
  private var virtualDisplay: VirtualDisplay? = null
  private var imageReader: ImageReader? = null
  private var audioRecord: AudioRecord? = null
  private var workerThread: HandlerThread? = null
  private var audioThread: Thread? = null
  private var controlThread: Thread? = null
  private var sessionDir: File? = null
  private var startMs: Long = 0L

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    createNotificationChannel()
    val notification = buildNotification("Capturing lecture slides & playback audio")

    // Android 14+ requires startForeground with FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
    // strictly BEFORE calling getMediaProjection().
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      startForeground(
        NOTIFICATION_ID,
        notification,
        ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
      )
    } else {
      startForeground(NOTIFICATION_ID, notification)
    }

    if (intent == null) {
      stopSelf()
      return START_NOT_STICKY
    }

    val resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, 0)
    @Suppress("DEPRECATION")
    val resultData: Intent? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      intent.getParcelableExtra(EXTRA_RESULT_DATA, Intent::class.java)
    } else {
      intent.getParcelableExtra(EXTRA_RESULT_DATA)
    }
    val sessionPath = intent.getStringExtra(EXTRA_SESSION_DIR)
    val chunkSeconds = intent.getIntExtra(EXTRA_CHUNK_SECONDS, 15).coerceIn(5, 60)

    if (resultData == null || sessionPath.isNullOrBlank()) {
      stopSelf()
      return START_NOT_STICKY
    }

    sessionDir = File(sessionPath).apply {
      File(this, "frames").mkdirs()
      File(this, "audio").mkdirs()
    }
    startMs = System.currentTimeMillis()
    running.set(true)

    val mgr = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
    val projection = mgr.getMediaProjection(resultCode, resultData)
    if (projection == null) {
      stopSelf()
      return START_NOT_STICKY
    }
    mediaProjection = projection

    // Android 14+ requires registering MediaProjection.Callback BEFORE createVirtualDisplay().
    workerThread = HandlerThread("autonotes-mp-callback").apply { start() }
    val callbackHandler = Handler(workerThread!!.looper)
    projection.registerCallback(object : MediaProjection.Callback() {
      override fun onStop() {
        stopCaptureInternal()
      }
    }, callbackHandler)

    startVideoLoop(projection, callbackHandler)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      startAudioLoop(projection, chunkSeconds)
    }
    startControlPoller()

    return START_NOT_STICKY
  }

  private fun startVideoLoop(projection: MediaProjection, handler: Handler) {
    val dm = resources.displayMetrics
    // Cap width at 1280px to keep RAM low during 1 fps capture.
    val scale = if (dm.widthPixels > 1280) 1280f / dm.widthPixels else 1f
    val width = (dm.widthPixels * scale).toInt().coerceAtLeast(320)
    val height = (dm.heightPixels * scale).toInt().coerceAtLeast(240)

    val reader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 2)
    imageReader = reader
    virtualDisplay = projection.createVirtualDisplay(
      "AutoNotesCapture",
      width,
      height,
      dm.densityDpi,
      DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
      reader.surface,
      null,
      handler
    )

    val captureRunnable = object : Runnable {
      override fun run() {
        if (!running.get()) return
        if (!pauseVideo.get()) {
          captureOneFrame(reader)
        }
        handler.postDelayed(this, 1000L)
      }
    }
    handler.postDelayed(captureRunnable, 1000L)
  }

  private fun captureOneFrame(reader: ImageReader) {
    val img = reader.acquireLatestImage() ?: return
    try {
      val plane = img.planes[0]
      val buffer = plane.buffer
      val pixelStride = plane.pixelStride
      val rowStride = plane.rowStride
      val rowPadding = rowStride - pixelStride * img.width
      val rawBmp = Bitmap.createBitmap(
        img.width + rowPadding / pixelStride,
        img.height,
        Bitmap.Config.ARGB_8888
      )
      rawBmp.copyPixelsFromBuffer(buffer)
      val cropped = Bitmap.createBitmap(rawBmp, 0, 0, img.width, img.height)
      rawBmp.recycle()

      val idx = framesSaved.incrementAndGet()
      val elapsed = (System.currentTimeMillis() - startMs).coerceAtLeast(0L)
      val fname = String.format("f_%06d_t%09d.png", idx, elapsed)
      val target = File(File(sessionDir, "frames"), fname)
      FileOutputStream(target).use { fos ->
        cropped.compress(Bitmap.CompressFormat.PNG, 90, fos)
      }
      cropped.recycle()
      writeStatusFile()
    } catch (_: Exception) {
      // Skip transient frame errors without crashing capture.
    } finally {
      img.close()
    }
  }

  private fun startAudioLoop(projection: MediaProjection, chunkSeconds: Int) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
    try {
      val config = AudioPlaybackCaptureConfiguration.Builder(projection)
        .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
        .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
        .addMatchingUsage(AudioAttributes.USAGE_GAME)
        .build()

      val format = AudioFormat.Builder()
        .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
        .setSampleRate(SAMPLE_RATE)
        .setChannelMask(AudioFormat.CHANNEL_IN_MONO)
        .build()

      val minBuf = AudioRecord.getMinBufferSize(
        SAMPLE_RATE,
        AudioFormat.CHANNEL_IN_MONO,
        AudioFormat.ENCODING_PCM_16BIT
      ).coerceAtLeast(4096)

      val recorder = AudioRecord.Builder()
        .setAudioFormat(format)
        .setBufferSizeInBytes(minBuf * 2)
        .setAudioPlaybackCaptureConfig(config)
        .build()
      audioRecord = recorder
      recorder.startRecording()

      val bytesPerChunk = SAMPLE_RATE * 2 * chunkSeconds
      audioThread = Thread({
        val readBuf = ByteArray(4096)
        val chunkOut = ByteArrayOutputStream(bytesPerChunk)
        while (running.get()) {
          val n = recorder.read(readBuf, 0, readBuf.size)
          if (n > 0 && !pauseAudio.get()) {
            chunkOut.write(readBuf, 0, n)
            if (chunkOut.size() >= bytesPerChunk) {
              flushWavChunk(chunkOut.toByteArray())
              chunkOut.reset()
            }
          }
        }
        if (chunkOut.size() > 0) {
          flushWavChunk(chunkOut.toByteArray())
        }
      }, "autonotes-android-audio").apply { start() }
    } catch (_: SecurityException) {
      // Missing RECORD_AUDIO permission; video capture continues cleanly.
    }
  }

  private fun flushWavChunk(pcmBytes: ByteArray) {
    val idx = audioChunksSaved.incrementAndGet()
    val fname = String.format("chunk_%04d.wav", idx)
    val outFile = File(File(sessionDir, "audio"), fname)
    val header = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN).apply {
      put("RIFF".toByteArray())
      putInt(36 + pcmBytes.size)
      put("WAVE".toByteArray())
      put("fmt ".toByteArray())
      putInt(16)
      putShort(1)
      putShort(1)
      putInt(SAMPLE_RATE)
      putInt(SAMPLE_RATE * 2)
      putShort(2)
      putShort(16)
      put("data".toByteArray())
      putInt(pcmBytes.size)
    }.array()

    FileOutputStream(outFile).use { fos ->
      fos.write(header)
      fos.write(pcmBytes)
    }
    writeStatusFile()
  }

  private fun startControlPoller() {
    val controlFile = File(cacheDir, "capture_control.json")
    controlThread = Thread({
      while (running.get()) {
        try {
          if (controlFile.isFile) {
            val obj = JSONObject(controlFile.readText())
            pauseVideo.set(obj.optBoolean("pause_video", false))
            pauseAudio.set(obj.optBoolean("pause_audio", false))
            if (obj.optString("command") == "stop") {
              stopCaptureInternal()
              break
            }
          }
        } catch (_: Exception) {
        }
        Thread.sleep(300L)
      }
    }, "autonotes-control-poll").apply { start() }
  }

  private fun writeStatusFile() {
    try {
      val payload = JSONObject().apply {
        put("active", running.get())
        put("frames_saved", framesSaved.get())
        put("audio_chunks_saved", audioChunksSaved.get())
        put("pause_video", pauseVideo.get())
        put("pause_audio", pauseAudio.get())
      }
      File(cacheDir, "capture_status.json").writeText(payload.toString())
    } catch (_: Exception) {
    }
  }

  private fun stopCaptureInternal() {
    if (!running.getAndSet(false)) return
    try { audioRecord?.stop() } catch (_: Exception) {}
    try { audioRecord?.release() } catch (_: Exception) {}
    audioRecord = null
    try { virtualDisplay?.release() } catch (_: Exception) {}
    virtualDisplay = null
    try { imageReader?.close() } catch (_: Exception) {}
    imageReader = null
    try { mediaProjection?.stop() } catch (_: Exception) {}
    mediaProjection = null
    workerThread?.quitSafely()
    workerThread = null
    writeStatusFile()
    stopForeground(STOP_FOREGROUND_REMOVE)
    stopSelf()
  }

  override fun onDestroy() {
    stopCaptureInternal()
    super.onDestroy()
  }

  private fun createNotificationChannel() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val mgr = getSystemService(NotificationManager::class.java)
      val ch = NotificationChannel(
        CHANNEL_ID,
        "AutoNotes Capture",
        NotificationManager.IMPORTANCE_LOW
      )
      mgr.createNotificationChannel(ch)
    }
  }

  private fun buildNotification(text: String): Notification {
    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Notification.Builder(this, CHANNEL_ID)
    } else {
      @Suppress("DEPRECATION")
      Notification.Builder(this)
    }
    return builder
      .setContentTitle("AutoNotes Recording Active")
      .setContentText(text)
      .setSmallIcon(android.R.drawable.ic_btn_speak_now)
      .setOngoing(true)
      .build()
  }
}
