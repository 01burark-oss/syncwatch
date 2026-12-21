package dev.syncwatch.app

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.webkit.JavascriptInterface
import androidx.core.content.FileProvider
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL

/**
 * Uygulama içinden güncelleme köprüsü (SyncWatchUpdate). Sayfa build() ile bu
 * APK'nın derleme numarasını alır, sitedeki /indir/android.json ile karşılaştırır.
 * Yeni sürüm varsa start() APK'yı indirir, install() Android'in kurulum ekranını açar.
 * Aynı imza ile kurulduğu için eskisinin üstüne yüklenir; veriler silinmez.
 */
class UpdateBridge(private val activity: Activity) {
  @Volatile private var state = "idle"
  @Volatile private var done = 0L
  @Volatile private var total = 0L

  private val apk: File get() = File(activity.cacheDir, "guncelleme/syncwatch.apk")

  /** CI derleme numarası (versionCode = 1_000_000 + numara); yerel derlemede 0. */
  @JavascriptInterface
  fun build(): Int {
    return try {
      val info = activity.packageManager.getPackageInfo(activity.packageName, 0)
      val code = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) info.longVersionCode
        else @Suppress("DEPRECATION") info.versionCode.toLong()
      (code - 1_000_000).coerceAtLeast(0).toInt()
    } catch (e: Exception) {
      0
    }
  }

  @JavascriptInterface
  fun start(url: String): Boolean {
    if (!url.startsWith("https://syncwatch.01burark.workers.dev/")) return false
    synchronized(this) {
      if (state == "downloading") return true
      state = "downloading"
      done = 0
      total = 0
    }
    Thread {
      try {
        val conn = URL(url).openConnection() as HttpURLConnection
        conn.connectTimeout = 15_000
        conn.readTimeout = 30_000
        conn.setRequestProperty("Cache-Control", "no-cache")
        if (conn.responseCode != 200) throw Exception("HTTP ${conn.responseCode}")
        total = conn.contentLengthLong
        val file = apk
        file.parentFile?.mkdirs()
        conn.inputStream.use { input ->
          FileOutputStream(file).use { out ->
            val buf = ByteArray(64 * 1024)
            while (true) {
              val n = input.read(buf)
              if (n < 0) break
              out.write(buf, 0, n)
              done += n
            }
          }
        }
        state = "ready"
      } catch (e: Exception) {
        state = "error"
      }
    }.start()
    return true
  }

  /** {"state":"idle|downloading|ready|error","done":…,"total":…} */
  @JavascriptInterface
  fun progress(): String = "{\"state\":\"$state\",\"done\":$done,\"total\":$total}"

  /**
   * "ok": kurulum ekranı açıldı. "izin": önce "bilinmeyen uygulamaları yükle"
   * izni gerekiyor, ayar ekranı açıldı. "yok": indirilmiş APK yok. "hata": açılamadı.
   */
  @JavascriptInterface
  fun install(): String {
    if (state != "ready" || !apk.exists()) return "yok"
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !activity.packageManager.canRequestPackageInstalls()) {
      activity.runOnUiThread {
        try {
          activity.startActivity(
            Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + activity.packageName))
          )
        } catch (e: ActivityNotFoundException) {
        }
      }
      return "izin"
    }
    return try {
      val uri = FileProvider.getUriForFile(activity, activity.packageName + ".fileprovider", apk)
      val intent = Intent(Intent.ACTION_VIEW)
        .setDataAndType(uri, "application/vnd.android.package-archive")
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
      activity.runOnUiThread {
        try { activity.startActivity(intent) } catch (e: ActivityNotFoundException) {}
      }
      "ok"
    } catch (e: Exception) {
      "hata"
    }
  }
}
