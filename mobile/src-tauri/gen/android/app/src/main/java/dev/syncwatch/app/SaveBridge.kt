package dev.syncwatch.app

import android.content.ContentValues
import android.content.Context
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.MimeTypeMap
import java.io.File
import java.io.FileOutputStream
import java.io.OutputStream
import java.util.UUID

/**
 * İndirilen videoyu telefonun İndirilenler/SyncWatch klasörüne yazar.
 * WebView blob linkini indiremediği için sayfa dosyayı parça parça
 * (base64) bu köprüye verir. Android 10 ve sonrasında depolama izni
 * gerekmez (MediaStore); daha eskilerde uygulamanın kendi klasörüne yazar.
 */
class SaveBridge(private val context: Context) {
  private class Session(val out: OutputStream, val uri: Uri?, val file: File?, val label: String)
  private val sessions = HashMap<String, Session>()

  @JavascriptInterface
  fun begin(name: String, mime: String): String {
    return try {
      val clean = name.replace(Regex("[\\\\/:*?\"<>|\\x00-\\x1f]"), "_").trim().take(150).ifEmpty { "video" }
      val ext = clean.substringAfterLast('.', "").lowercase()
      val type = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext)
        ?: mime.takeIf { it.contains('/') && !it.contains('*') }
        ?: "application/octet-stream"
      val id = UUID.randomUUID().toString()
      val session = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        val values = ContentValues().apply {
          put(MediaStore.MediaColumns.DISPLAY_NAME, clean)
          put(MediaStore.MediaColumns.MIME_TYPE, type)
          put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/SyncWatch")
          put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val uri = context.contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: return ""
        val out = context.contentResolver.openOutputStream(uri, "w") ?: return ""
        Session(out.buffered(1 shl 20), uri, null, "İndirilenler/SyncWatch/$clean")
      } else {
        val dir = context.getExternalFilesDir(Environment.DIRECTORY_MOVIES) ?: return ""
        dir.mkdirs()
        val file = File(dir, clean)
        Session(FileOutputStream(file).buffered(1 shl 20), null, file, file.absolutePath)
      }
      synchronized(sessions) { sessions[id] = session }
      id
    } catch (e: Exception) {
      ""
    }
  }

  @JavascriptInterface
  fun write(id: String, base64: String): Boolean {
    val s = synchronized(sessions) { sessions[id] } ?: return false
    return try {
      s.out.write(Base64.decode(base64, Base64.DEFAULT))
      true
    } catch (e: Exception) {
      false
    }
  }

  @JavascriptInterface
  fun finish(id: String): String {
    val s = synchronized(sessions) { sessions.remove(id) } ?: return ""
    return try {
      s.out.close()
      if (s.uri != null) {
        val values = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
        context.contentResolver.update(s.uri, values, null, null)
      }
      if (s.file != null) MediaScannerConnection.scanFile(context, arrayOf(s.file.absolutePath), null, null)
      s.label
    } catch (e: Exception) {
      cleanup(s)
      ""
    }
  }

  @JavascriptInterface
  fun abort(id: String) {
    val s = synchronized(sessions) { sessions.remove(id) } ?: return
    try { s.out.close() } catch (_: Exception) {}
    cleanup(s)
  }

  private fun cleanup(s: Session) {
    try {
      if (s.uri != null) context.contentResolver.delete(s.uri, null, null)
      s.file?.delete()
    } catch (_: Exception) {}
  }
}
