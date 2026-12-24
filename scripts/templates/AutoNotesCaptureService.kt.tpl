package __PACKAGE_NAME__

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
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
import android.os.Looper
import android.provider.Settings
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.TextView
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.FileWriter
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.abs

/**
 * Android 10+ (API 29+) OS-level capture foreground service + Draggable Floating Control Bubble.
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
  private val manualPageMarks = AtomicLong(0)
  private val overlayRev = AtomicLong(0)

  @Volatile private var lastError: String = ""
  private var lastControlRev: Long = 0L

  private var mediaProjection: MediaProjection? = null
  private var virtualDisplay: VirtualDisplay? = null
  private var imageReader: ImageReader? = null
  private var audioRecord: AudioRecord? = null
  private var workerThread: HandlerThread? = null
  private var audioThread: Thread? = null
  private var controlThread: Thread? = null
  private var sessionDir: File? = null
  private var startMs: Long = 0L
  private var lastBitmap: Bitmap? = null

  private val mainHandler = Handler(Looper.getMainLooper())
  private var windowManager: WindowManager? = null
  private var bubbleRoot: LinearLayout? = null
  private var bubbleExpandedBar: LinearLayout? = null
  private var btnVid: TextView? = null
  private var btnAud: TextView? = null
  private var bubbleExpanded = false

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    createNotificationChannel()
    val notification = buildNotification("Capturing lecture slides & playback audio")

    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        startForeground(
          NOTIFICATION_ID,
          notification,
          ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
        )
      } else {
        startForeground(NOTIFICATION_ID, notification)
      }
    } catch (e: Exception) {
      lastError = "Foreground service start blocked: ${e.message}"
      writeStatusFile()
      stopSelf()
      return START_NOT_STICKY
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
      lastError = "Missing MediaProjection grant or session folder."
      writeStatusFile()
      stopSelf()
      return START_NOT_STICKY
    }

    sessionDir = File(sessionPath).apply {
      File(this, "frames").mkdirs()
      File(this, "audio").mkdirs()
    }
    startMs = System.currentTimeMillis()
    running.set(true)
    lastError = ""
    writeStatusFile()

    val mgr = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
    val projection = try {
      mgr.getMediaProjection(resultCode, resultData)
    } catch (e: Exception) {
      lastError = "MediaProjection error: ${e.message}"
      writeStatusFile()
      null
    }
    if (projection == null) {
      stopCaptureInternal()
      return START_NOT_STICKY
    }
    mediaProjection = projection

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
    mainHandler.post { attachFloatingBubbleIfPermitted() }

    return START_NOT_STICKY
  }

  private fun dp(v: Int): Int = (v * resources.displayMetrics.density).toInt()

  private fun makePillDrawable(bgHex: String, radiusDp: Int = 20): GradientDrawable {
    return GradientDrawable().apply {
      shape = GradientDrawable.RECTANGLE
      cornerRadius = dp(radiusDp).toFloat()
      setColor(Color.parseColor(bgHex))
      setStroke(dp(1), Color.parseColor("#33FFFFFF"))
    }
  }

  private fun attachFloatingBubbleIfPermitted() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !Settings.canDrawOverlays(this)) {
      return
    }
    try {
      val wm = getSystemService(Context.WINDOW_SERVICE) as WindowManager
      windowManager = wm

      val params = WindowManager.LayoutParams(
        WindowManager.LayoutParams.WRAP_CONTENT,
        WindowManager.LayoutParams.WRAP_CONTENT,
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O)
          WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        else
          @Suppress("DEPRECATION") WindowManager.LayoutParams.TYPE_PHONE,
        WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
        PixelFormat.TRANSLUCENT
      ).apply {
        gravity = Gravity.TOP or Gravity.START
        x = dp(12)
        y = dp(120)
      }

      val root = LinearLayout(this).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        background = makePillDrawable("#E6161B22", 24)
        setPadding(dp(8), dp(6), dp(8), dp(6))
      }

      val anchorBtn = TextView(this).apply {
        text = "AN ●"
        setTextColor(Color.parseColor("#38C172"))
        textSize = 12f
        setPadding(dp(8), dp(4), dp(8), dp(4))
      }

      val expandedBar = LinearLayout(this).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        visibility = View.GONE
      }

      fun makeChip(label: String, bgHex: String, onClick: () -> Unit): TextView {
        return TextView(this).apply {
          text = label
          setTextColor(Color.WHITE)
          textSize = 11f
          background = makePillDrawable(bgHex, 14)
          setPadding(dp(9), dp(5), dp(9), dp(5))
          val lp = LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
          )
          lp.marginStart = dp(5)
          layoutParams = lp
          setOnClickListener { onClick() }
        }
      }

      val vBtn = makeChip("Vid", "#2B3648") {
        val next = !pauseVideo.get()
        pauseVideo.set(next)
        overlayRev.incrementAndGet()
        refreshBubbleLabels()
        writeStatusFile()
      }
      val aBtn = makeChip("Aud", "#2B3648") {
        val next = !pauseAudio.get()
        pauseAudio.set(next)
        overlayRev.incrementAndGet()
        refreshBubbleLabels()
        writeStatusFile()
      }
      val flipBtn = makeChip("Flip", "#2F6F4E") {
        val idx = manualPageMarks.incrementAndGet()
        appendManualFlipEvent(idx)
        overlayRev.incrementAndGet()
        writeStatusFile()
      }
      val stopBtn = makeChip("Stop", "#B91C1C") {
        stopCaptureInternal()
      }

      btnVid = vBtn
      btnAud = aBtn
      bubbleExpandedBar = expandedBar

      expandedBar.addView(vBtn)
      expandedBar.addView(aBtn)
      expandedBar.addView(flipBtn)
      expandedBar.addView(stopBtn)
      root.addView(anchorBtn)
      root.addView(expandedBar)

      var initX = 0
      var initY = 0
      var touchX = 0f
      var touchY = 0f
      var moved = false
      anchorBtn.setOnTouchListener { _, event ->
        when (event.action) {
          MotionEvent.ACTION_DOWN -> {
            initX = params.x
            initY = params.y
            touchX = event.rawX
            touchY = event.rawY
            moved = false
            true
          }
          MotionEvent.ACTION_MOVE -> {
            val dx = (event.rawX - touchX).toInt()
            val dy = (event.rawY - touchY).toInt()
            if (abs(dx) > 6 || abs(dy) > 6) moved = true
            params.x = initX + dx
            params.y = initY + dy
            try { wm.updateViewLayout(root, params) } catch (_: Exception) {}
            true
          }
          MotionEvent.ACTION_UP -> {
            if (!moved) {
              bubbleExpanded = !bubbleExpanded
              expandedBar.visibility = if (bubbleExpanded) View.VISIBLE else View.GONE
            }
            true
          }
          else -> false
        }
      }

      wm.addView(root, params)
      bubbleRoot = root
      refreshBubbleLabels()
    } catch (_: Exception) {
    }
  }

  private fun refreshBubbleLabels() {
    mainHandler.post {
      val pv = pauseVideo.get()
      val pa = pauseAudio.get()
      btnVid?.text = if (pv) "Vid ❚❚" else "Vid"
      btnVid?.background = makePillDrawable(if (pv) "#B45309" else "#2B3648", 14)
      btnAud?.text = if (pa) "Aud ❚❚" else "Aud"
      btnAud?.background = makePillDrawable(if (pa) "#B45309" else "#2B3648", 14)
    }
  }

  private fun detachFloatingBubble() {
    mainHandler.post {
      try {
        bubbleRoot?.let { windowManager?.removeView(it) }
      } catch (_: Exception) {}
      bubbleRoot = null
      bubbleExpandedBar = null
    }
  }

  private fun appendManualFlipEvent(markIndex: Long) {
    try {
      val sdir = sessionDir ?: return
      val elapsed = (System.currentTimeMillis() - startMs).coerceAtLeast(0L)
      val rec = JSONObject().apply {
        put("ts_unix_ms", System.currentTimeMillis())
        put("event", "manual_page_mark")
        put("data", JSONObject().apply {
          put("mark_index", markIndex)
          put("elapsed_ms", elapsed)
          put("note", "Android Floating Bubble")
        })
      }
      FileWriter(File(sdir, "events.jsonl"), true).use { fw ->
        fw.write(rec.toString() + "\n")
      }
    } catch (_: Exception) {}
  }

  private fun startVideoLoop(projection: MediaProjection, handler: Handler) {
    val dm = resources.displayMetrics
    val scale = if (dm.widthPixels > 1280) 1280f / dm.widthPixels else 1f
    val width = (dm.widthPixels * scale).toInt().coerceAtLeast(320)
    val height = (dm.heightPixels * scale).toInt().coerceAtLeast(240)

    val reader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 3)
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
    val img = reader.acquireLatestImage()
    var bmpToSave: Bitmap? = null
    if (img != null) {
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
        lastBitmap?.recycle()
        lastBitmap = cropped
        bmpToSave = cropped
      } catch (_: Exception) {
      } finally {
        img.close()
      }
    } else {
      bmpToSave = lastBitmap
    }

    val bmp = bmpToSave ?: return
    try {
      val idx = framesSaved.incrementAndGet()
      val elapsed = (System.currentTimeMillis() - startMs).coerceAtLeast(0L)
      val fname = String.format("f_%06d_t%09d.jpg", idx, elapsed)
      val target = File(File(sessionDir, "frames"), fname)
      FileOutputStream(target).use { fos ->
        bmp.compress(Bitmap.CompressFormat.JPEG, 82, fos)
      }
      writeStatusFile()
    } catch (e: Exception) {
      lastError = "Frame save error: ${e.message}"
      writeStatusFile()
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
    } catch (e: SecurityException) {
      lastError = "Audio permission missing (grant Microphone/Audio to capture playback audio)."
      writeStatusFile()
    } catch (e: Exception) {
      lastError = "Audio capture unavailable: ${e.message}"
      writeStatusFile()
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
            val rev = obj.optLong("rev", 0L)
            if (obj.optString("command") == "stop") {
              stopCaptureInternal()
              break
            }
            if (rev > lastControlRev) {
              lastControlRev = rev
              pauseVideo.set(obj.optBoolean("pause_video", false))
              pauseAudio.set(obj.optBoolean("pause_audio", false))
              refreshBubbleLabels()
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
        put("manual_page_marks", manualPageMarks.get())
        put("pause_video", pauseVideo.get())
        put("pause_audio", pauseAudio.get())
        put("overlay_rev", overlayRev.get())
        put("last_error", lastError)
      }
      File(cacheDir, "capture_status.json").writeText(payload.toString())
    } catch (_: Exception) {
    }
  }

  private fun stopCaptureInternal() {
    if (!running.getAndSet(false)) return
    detachFloatingBubble()
    try { audioRecord?.stop() } catch (_: Exception) {}
    try { audioRecord?.release() } catch (_: Exception) {}
    audioRecord = null
    try { virtualDisplay?.release() } catch (_: Exception) {}
    virtualDisplay = null
    try { imageReader?.close() } catch (_: Exception) {}
    imageReader = null
    try { mediaProjection?.stop() } catch (_: Exception) {}
    mediaProjection = null
    try { lastBitmap?.recycle() } catch (_: Exception) {}
    lastBitmap = null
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
