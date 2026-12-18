package dev.syncwatch.app

import android.Manifest
import android.app.Activity
import android.os.Build
import android.webkit.JavascriptInterface
import androidx.core.app.ActivityCompat
import androidx.core.app.NotificationManagerCompat

/**
 * Sayfadan bildirimlere köprü (JS adı: SyncWatchPush).
 * token(): Firebase cihaz kaydı (henüz yoksa boş); allowed(): bildirim izni var mı;
 * ask(): Android 13+ için izin penceresini aç.
 */
class PushBridge(private val activity: Activity) {
  private val ctx = activity.applicationContext

  @JavascriptInterface
  fun token(): String {
    val t = PushService.savedToken(ctx)
    if (t.isEmpty()) PushService.refreshToken(ctx)
    return t
  }

  @JavascriptInterface
  fun allowed(): Boolean = NotificationManagerCompat.from(ctx).areNotificationsEnabled()

  @JavascriptInterface
  fun ask() {
    if (Build.VERSION.SDK_INT < 33) return
    activity.runOnUiThread {
      ActivityCompat.requestPermissions(activity, arrayOf(Manifest.permission.POST_NOTIFICATIONS), 7303)
    }
  }
}
