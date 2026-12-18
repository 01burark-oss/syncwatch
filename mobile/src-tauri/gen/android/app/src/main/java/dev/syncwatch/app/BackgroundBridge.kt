package dev.syncwatch.app

import android.Manifest
import android.app.Activity
import android.content.pm.PackageManager
import android.os.Build
import android.webkit.JavascriptInterface
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat

/**
 * Sayfadan arka plan aktarım servisine köprü (JS adı: SyncWatchBg).
 * start(): indirme/gönderme başladı; update(): ilerleme; stop(): bitti.
 */
class BackgroundBridge(private val activity: Activity) {
  private val ctx = activity.applicationContext

  @JavascriptInterface
  fun start(title: String, text: String, pct: Int): Boolean {
    askNotificationPermission()
    return TransferService.start(ctx, title, text, pct)
  }

  @JavascriptInterface
  fun update(title: String, text: String, pct: Int) = TransferService.update(ctx, title, text, pct)

  @JavascriptInterface
  fun stop() = TransferService.stop(ctx)

  @JavascriptInterface
  fun isRunning(): Boolean = TransferService.running

  // Android 13+: bildirim izni yoksa servis yine çalışır ama ilerleme görünmez. Bir kez sor.
  private fun askNotificationPermission() {
    if (Build.VERSION.SDK_INT < 33) return
    if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return
    val prefs = ctx.getSharedPreferences("syncwatch", 0)
    if (prefs.getBoolean("askedNotif", false)) return
    prefs.edit().putBoolean("askedNotif", true).apply()
    activity.runOnUiThread {
      ActivityCompat.requestPermissions(activity, arrayOf(Manifest.permission.POST_NOTIFICATIONS), 7302)
    }
  }
}
