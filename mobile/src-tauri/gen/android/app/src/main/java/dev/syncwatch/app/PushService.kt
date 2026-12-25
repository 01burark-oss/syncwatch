package dev.syncwatch.app

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

/**
 * Sunucudan gelen bildirimler (Firebase): oda daveti, arkadaşlık isteği, sohbet mesajı.
 * Mesaj yalnızca veri taşır { title, body, url, tag, kind, k? }; bildirimi burada kurarız ki
 * dokununca uygulama doğru odaya gitsin. Davette iki düğme de çıkar (InviteReply.kt).
 */
class PushService : FirebaseMessagingService() {
  companion object {
    internal const val CHANNEL = "social"
    internal const val SITE = "https://syncwatch.01burark.workers.dev"
    private const val PREFS = "syncwatch"
    private const val KEY_TOKEN = "fcmToken"

    fun savedToken(ctx: Context): String =
      ctx.getSharedPreferences(PREFS, 0).getString(KEY_TOKEN, "") ?: ""

    private fun saveToken(ctx: Context, token: String) {
      ctx.getSharedPreferences(PREFS, 0).edit().putString(KEY_TOKEN, token).apply()
    }

    /** Cihaz kaydını al ve sakla; sayfa köprüden (SyncWatchPush.token) okur. */
    fun refreshToken(ctx: Context) {
      try {
        FirebaseMessaging.getInstance().token.addOnSuccessListener { t ->
          if (!t.isNullOrEmpty()) saveToken(ctx.applicationContext, t)
        }
      } catch (e: Exception) {
        // Firebase ayarlı değil (firebase.xml yok): bildirimler kapalı kalır.
      }
    }

    private fun ensureChannel(ctx: Context) {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
      val nm = ctx.getSystemService(NotificationManager::class.java)
      if (nm.getNotificationChannel(CHANNEL) == null) {
        nm.createNotificationChannel(
          NotificationChannel(CHANNEL, "Davetler ve mesajlar", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "Arkadaşın seni odaya çağırınca, istek gönderince ya da yazınca"
          }
        )
      }
    }
  }

  override fun onNewToken(token: String) {
    saveToken(applicationContext, token)
  }

  override fun onMessageReceived(message: RemoteMessage) {
    val d = message.data
    val title = d["title"] ?: return
    val body = d["body"] ?: ""
    val tag = d["tag"] ?: "syncwatch"
    val path = d["url"] ?: "/"
    val ctx = applicationContext
    if (!NotificationManagerCompat.from(ctx).areNotificationsEnabled()) return
    ensureChannel(ctx)

    // Oda daveti / sohbet: davet linki gibi aç (deep-link eklentisi odaya götürür).
    // Diğerleri: uygulamayı olduğu yerden öne getir.
    val open = Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_NEW_TASK)
    if (path.startsWith("/?oda=") || path.startsWith("/?dizi=")) {
      open.action = Intent.ACTION_VIEW
      open.data = Uri.parse(SITE + path)
    }
    val pi = PendingIntent.getActivity(
      ctx, tag.hashCode(), open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    )
    val n = NotificationCompat.Builder(ctx, CHANNEL)
      .setSmallIcon(R.drawable.ic_notify)
      .setColor(0xFF4FCF7F.toInt())
      .setContentTitle(title)
      .setContentText(body)
      .setStyle(NotificationCompat.BigTextStyle().bigText(body))
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setCategory(NotificationCompat.CATEGORY_MESSAGE)
      .setAutoCancel(true)
      .setContentIntent(pi)
      .apply { if (d["kind"] == "invite") InviteReply.addActions(ctx, this, open, title, tag, path, d["k"]) }
      .build()
    try {
      NotificationManagerCompat.from(ctx).notify(tag, 7400, n)
    } catch (e: SecurityException) {
      // Bildirim izni yok.
    }
  }
}
