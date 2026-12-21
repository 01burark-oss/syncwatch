package dev.syncwatch.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat

/**
 * İndirme/gönderme sürerken uygulamayı arka planda ve ekran kilitliyken ayakta tutar.
 * Bildirim çubuğunda ilerlemeyi gösteren bir ön plan servisi; telefonu ve Wi-Fi'yi
 * uyanık tutar. Aktarımın kendisi sayfada (WebView) çalışmaya devam eder.
 */
class TransferService : Service() {
  companion object {
    private const val CHANNEL = "transfer"
    private const val NOTIF_ID = 7301
    @Volatile var running = false
      private set

    // Başlatma istendi ama servis henüz öne geçmedi. Bu sırada stopService çağrılırsa
    // Android uygulamayı çökertir (startForeground hiç çağrılmamış sayılır); durdurma
    // isteği servis öne geçince yerine getirilir.
    private val lock = Any()
    private var starting = false
    private var stopWanted = false

    private fun ensureChannel(ctx: Context) {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
      val nm = ctx.getSystemService(NotificationManager::class.java)
      if (nm.getNotificationChannel(CHANNEL) == null) {
        nm.createNotificationChannel(
          NotificationChannel(CHANNEL, "İndirme ve gönderme", NotificationManager.IMPORTANCE_LOW).apply {
            description = "Uygulama arka plandayken dosya aktarımı sürerken görünür"
            setShowBadge(false)
          }
        )
      }
    }

    fun build(ctx: Context, title: String, text: String, pct: Int): Notification {
      ensureChannel(ctx)
      val open = Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
      val pi = PendingIntent.getActivity(ctx, 0, open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
      return NotificationCompat.Builder(ctx, CHANNEL)
        .setSmallIcon(android.R.drawable.stat_sys_download)
        .setContentTitle(title)
        .setContentText(text)
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .setSilent(true)
        .setContentIntent(pi)
        .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
        .setProgress(100, pct.coerceIn(0, 100), pct < 0)
        .build()
    }

    /** Servisi başlatır; uygulama ön plandayken çağrılmalı (indirme dokunuşla başlar). */
    fun start(ctx: Context, title: String, text: String, pct: Int): Boolean {
      if (running) { update(ctx, title, text, pct); return true }
      synchronized(lock) { starting = true; stopWanted = false }
      return try {
        val i = Intent(ctx, TransferService::class.java)
          .putExtra("title", title).putExtra("text", text).putExtra("pct", pct)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) ctx.startForegroundService(i) else ctx.startService(i)
        true
      } catch (e: Exception) {
        // Android 12+ arka plandan ön plan servisi başlatmaya izin vermez.
        synchronized(lock) { starting = false }
        false
      }
    }

    /** Bildirimi günceller (servis çalışırken). */
    fun update(ctx: Context, title: String, text: String, pct: Int) {
      if (!running) return
      try {
        ctx.getSystemService(NotificationManager::class.java).notify(NOTIF_ID, build(ctx, title, text, pct))
      } catch (_: Exception) {}
    }

    fun stop(ctx: Context) {
      synchronized(lock) {
        if (starting) { stopWanted = true; return }
        running = false
      }
      try { ctx.stopService(Intent(ctx, TransferService::class.java)) } catch (_: Exception) {}
    }
  }

  private var wakeLock: PowerManager.WakeLock? = null
  private var wifiLock: WifiManager.WifiLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val n = build(
      this,
      intent?.getStringExtra("title") ?: "SyncWatch",
      intent?.getStringExtra("text") ?: "Dosya aktarılıyor",
      intent?.getIntExtra("pct", -1) ?: -1
    )
    try {
      ServiceCompat.startForeground(
        this, NOTIF_ID, n,
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC else 0
      )
    } catch (e: Exception) {
      synchronized(lock) { starting = false }
      stopSelf()
      return START_NOT_STICKY
    }
    val drop = synchronized(lock) {
      starting = false
      running = !stopWanted
      stopWanted
    }
    if (drop) {
      stopSelf(startId)
      return START_NOT_STICKY
    }
    acquireLocks()
    return START_NOT_STICKY
  }

  @Suppress("DEPRECATION")
  private fun acquireLocks() {
    if (wakeLock == null) {
      wakeLock = (getSystemService(Context.POWER_SERVICE) as PowerManager)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "SyncWatch:transfer").apply {
          setReferenceCounted(false)
          acquire(6 * 60 * 60 * 1000L)
        }
    }
    if (wifiLock == null) {
      try {
        val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) WifiManager.WIFI_MODE_FULL_HIGH_PERF else WifiManager.WIFI_MODE_FULL
        wifiLock = (applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager)
          .createWifiLock(mode, "SyncWatch:transfer").apply {
            setReferenceCounted(false)
            acquire()
          }
      } catch (_: Exception) {}
    }
  }

  private fun releaseLocks() {
    try { wakeLock?.takeIf { it.isHeld }?.release() } catch (_: Exception) {}
    try { wifiLock?.takeIf { it.isHeld }?.release() } catch (_: Exception) {}
    wakeLock = null
    wifiLock = null
  }

  // Android 15+: veri eşitleme servisinin günlük süresi dolunca hemen durmalı.
  override fun onTimeout(startId: Int, fgsType: Int) {
    stopSelf()
  }

  override fun onDestroy() {
    running = false
    releaseLocks()
    super.onDestroy()
  }
}
