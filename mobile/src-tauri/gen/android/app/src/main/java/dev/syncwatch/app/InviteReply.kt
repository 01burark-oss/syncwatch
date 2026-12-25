package dev.syncwatch.app

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import java.net.HttpURLConnection
import java.net.URL

/**
 * Davet bildirimindeki düğmeler: "Geliyorum" odayı açar, "10 dakikaya" uygulamayı açmadan
 * çağırana haber yollar.
 *
 * Kimlik: oturum çerezi bildirime konmaz ve buradan okunmaz. Sunucu her davete tek
 * kullanımlık, iki saatlik bir anahtar (k) koyar; o anahtar yalnızca o davete "10 dakikaya"
 * demeye yarar (worker/friends.ts inviteReply). Eski sunucu k yollamazsa düğme çıkmaz.
 */
class InviteReplyReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val ctx = context.applicationContext
    val key = intent.getStringExtra(InviteReply.KEY) ?: return
    val tag = intent.getStringExtra(InviteReply.TAG) ?: return
    val path = intent.getStringExtra(InviteReply.PATH) ?: "/"
    val title = intent.getStringExtra(InviteReply.TITLE) ?: "SyncWatch"
    // Yayın alıcısının ~10 saniyesi var; ağ işi ayrı iş parçacığında, süreler ona göre kısa.
    val pending = goAsync()
    Thread {
      try {
        InviteReply.showResult(ctx, title, tag, path, key, InviteReply.send(key))
      } finally {
        pending.finish()
      }
    }.start()
  }
}

object InviteReply {
  const val NOTIFY_ID = 7400 // PushService ile aynı: sonuç aynı bildirimin yerine geçer
  const val KEY = "k"
  const val TAG = "tag"
  const val PATH = "path"
  const val TITLE = "title"

  /** open: bildirime dokununca çalışan niyet (PushService kurar). */
  fun addActions(ctx: Context, b: NotificationCompat.Builder, open: Intent, title: String, tag: String, path: String, key: String?) {
    if (key.isNullOrEmpty()) return
    val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    // Etkinlik doğrudan açılır (Android 12+ yayın alıcısından etkinlik açtırmaz). Düğmeye
    // basınca bildirim kendiliğinden kapanmaz; MainActivity bu ekle kapatır.
    val join = PendingIntent.getActivity(ctx, ("gel-$tag").hashCode(), Intent(open).putExtra(TAG, tag), flags)
    val later = PendingIntent.getBroadcast(
      ctx, ("sonra-$tag").hashCode(),
      Intent(ctx, InviteReplyReceiver::class.java)
        .putExtra(KEY, key).putExtra(TAG, tag).putExtra(PATH, path).putExtra(TITLE, title),
      flags
    )
    b.addAction(R.drawable.ic_notify, "Geliyorum", join)
    b.addAction(R.drawable.ic_notify, "10 dakikaya", later)
  }

  /** Uygulama "Geliyorum" ile açıldıysa bildirimi kapat. */
  fun opened(ctx: Context, intent: Intent?) {
    val tag = intent?.getStringExtra(TAG) ?: return
    NotificationManagerCompat.from(ctx).cancel(tag, NOTIFY_ID)
  }

  /** HTTP durumu; ulaşılamadıysa 0. */
  internal fun send(key: String): Int {
    var conn: HttpURLConnection? = null
    return try {
      conn = URL(PushService.SITE + "/api/davet/cevap").openConnection() as HttpURLConnection
      conn.requestMethod = "POST"
      conn.connectTimeout = 4_000
      conn.readTimeout = 4_000
      conn.doOutput = true
      conn.setRequestProperty("Content-Type", "application/json")
      conn.outputStream.use { it.write("{\"k\":\"$key\"}".toByteArray()) }
      conn.responseCode
    } catch (e: Exception) {
      0
    } finally {
      conn?.disconnect()
    }
  }

  internal fun showResult(ctx: Context, title: String, tag: String, path: String, key: String, status: Int) {
    if (!NotificationManagerCompat.from(ctx).areNotificationsEnabled()) return
    val open = Intent(ctx, MainActivity::class.java)
      .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_NEW_TASK)
      .setAction(Intent.ACTION_VIEW)
      .setData(Uri.parse(PushService.SITE + path))
    val done = status == 200
    val gone = status == 403 || status == 410
    val body = when {
      done -> "10 dakikaya geleceğini biliyor. Hazır olunca dokun."
      gone -> "Bu davetin süresi geçmiş."
      else -> "Haber gönderilemedi. Tekrar dene ya da dokunup odaya gir."
    }
    val b = NotificationCompat.Builder(ctx, PushService.CHANNEL)
      .setSmallIcon(R.drawable.ic_notify)
      .setColor(0xFF4FCF7F.toInt())
      .setContentTitle(if (done) "Haber verildi" else title)
      .setContentText(body)
      .setStyle(NotificationCompat.BigTextStyle().bigText(body))
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setOnlyAlertOnce(true)
      .setAutoCancel(true)
      .setContentIntent(
        PendingIntent.getActivity(
          ctx, tag.hashCode(), open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
      )
    if (!done && !gone) addActions(ctx, b, open, title, tag, path, key)
    try {
      NotificationManagerCompat.from(ctx).notify(tag, NOTIFY_ID, b.build())
    } catch (e: SecurityException) {
      // Bildirim izni yok.
    }
  }
}
