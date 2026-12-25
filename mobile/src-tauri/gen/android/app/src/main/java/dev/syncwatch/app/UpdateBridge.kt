package dev.syncwatch.app

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.net.ConnectivityManager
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
 * İnen dosya sürüm numarasıyla tanınır (readyBuild), uygulama kapansa da unutulmaz; böylece
 * sayfa onu arkada indirtip kartı doğrudan "Kur" ile gösterebilir (web/guncelle.js).
 * Aynı imza ile kurulduğu için eskisinin üstüne yüklenir; veriler silinmez.
 */
class UpdateBridge(private val activity: Activity) {
  @Volatile private var state = "idle"
  @Volatile private var done = 0L
  @Volatile private var total = 0L
  @Volatile private var cancel = false

  private val dir: File get() = File(activity.cacheDir, "guncelleme")
  // Bu ada yalnızca sonuna kadar inmiş ve denetlenmiş dosya, yeniden adlandırılarak gelir.
  private val apk: File get() = File(dir, "syncwatch-hazir.apk")

  /** CI derleme numarası (versionCode = 1_000_000 + numara); yerel derlemede 0. */
  @JavascriptInterface
  fun build(): Int {
    return try {
      buildOf(activity.packageManager.getPackageInfo(activity.packageName, 0))
    } catch (e: Exception) {
      0
    }
  }

  private fun buildOf(info: PackageInfo): Int {
    val code = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) info.longVersionCode
      else @Suppress("DEPRECATION") info.versionCode.toLong()
    return (code - 1_000_000).coerceAtLeast(0).toInt()
  }

  /** Dosya bu uygulamanın APK'sıysa derleme numarası, değilse (yarım, bozuk) 0. */
  private fun apkBuild(file: File): Int {
    if (!file.exists()) return 0
    return try {
      val info = activity.packageManager.getPackageArchiveInfo(file.path, 0)
      if (info == null || info.packageName != activity.packageName) 0 else buildOf(info)
    } catch (e: Exception) {
      0
    }
  }

  /**
   * Kurulmaya hazır, inmiş APK'nın derleme numarası; yoksa 0. Zaten kurulmuş sürümün
   * dosyası (ve eski köprünün yarım kalmış olabilen dosyası) burada silinir, yer kaplamasın.
   */
  @JavascriptInterface
  fun readyBuild(): Int {
    synchronized(this) {
      File(dir, "syncwatch.apk").delete()
      val b = apkBuild(apk)
      if (b > build()) return b
      apk.delete()
      return 0
    }
  }

  /** Bağlantı mobil veri ya da ölçülü mü? Bilinmiyorsa evet. */
  @JavascriptInterface
  fun metered(): Boolean = try {
    val cm = activity.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    cm.activeNetwork == null || cm.isActiveNetworkMetered
  } catch (e: Exception) {
    true
  }

  /** Arkadaki indirmeyi bırak (odaya girildi ya da mobil veriye geçildi). */
  @JavascriptInterface
  fun stop() {
    cancel = true
  }

  @JavascriptInterface
  fun start(url: String): Boolean {
    if (!url.startsWith("https://syncwatch.01burark.workers.dev/")) return false
    synchronized(this) {
      cancel = false
      if (state == "downloading") return true
      state = "downloading"
      done = 0
      total = 0
    }
    Thread {
      var conn: HttpURLConnection? = null
      var file: File? = null
      try {
        dir.mkdirs()
        // Yarıda kalmış eski indirmeler silinir. Ad her seferinde ayrı: etkinlik yeniden
        // kurulduysa eski iş parçacığı aynı dosyaya yazıp içini karıştıramasın.
        dir.listFiles { f -> f.name.endsWith(".part") }?.forEach { it.delete() }
        val part = File.createTempFile("syncwatch", ".part", dir)
        file = part
        conn = URL(url).openConnection() as HttpURLConnection
        conn.connectTimeout = 15_000
        conn.readTimeout = 30_000
        conn.setRequestProperty("Cache-Control", "no-cache")
        conn.setRequestProperty("Accept-Encoding", "identity") // boyu bilinsin
        if (conn.responseCode != 200) throw Exception("HTTP ${conn.responseCode}")
        total = conn.contentLengthLong
        conn.inputStream.use { input ->
          FileOutputStream(part).use { out ->
            val buf = ByteArray(64 * 1024)
            while (true) {
              if (cancel) throw Exception("bırakıldı")
              val n = input.read(buf)
              if (n < 0) break
              out.write(buf, 0, n)
              done += n
            }
            out.fd.sync()
          }
        }
        if (total > 0 && done != total) throw Exception("eksik indi")
        if (apkBuild(part) <= build()) throw Exception("bozuk ya da eski")
        synchronized(this) {
          if (!part.renameTo(apk)) throw Exception("yazılamadı")
          state = "ready"
        }
      } catch (e: Exception) {
        file?.delete()
        state = if (cancel) "idle" else "error"
      } finally {
        conn?.disconnect()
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
    if (readyBuild() == 0) return "yok"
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
