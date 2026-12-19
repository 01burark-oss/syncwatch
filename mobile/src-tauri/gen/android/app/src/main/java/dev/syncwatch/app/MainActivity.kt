package dev.syncwatch.app

import android.app.UiModeManager
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.ConsoleMessage
import android.webkit.GeolocationPermissions
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.widget.FrameLayout
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat

class MainActivity : TauriActivity() {
  /** Televizyonda mı (Android TV / Google TV): kumandayla gezinme ve Geri tuşu buna göre. */
  private val isTv: Boolean by lazy {
    val ui = getSystemService(UI_MODE_SERVICE) as? UiModeManager
    ui?.currentModeType == Configuration.UI_MODE_TYPE_TELEVISION ||
      packageManager.hasSystemFeature(PackageManager.FEATURE_LEANBACK) ||
      !packageManager.hasSystemFeature(PackageManager.FEATURE_TOUCHSCREEN)
  }
  private var web: WebView? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    window.decorView.setBackgroundColor(android.graphics.Color.BLACK)
  }

  override fun onWebViewCreate(webView: WebView) {
    // Site, uygulamanın içinde açıldığını bu ekten anlar.
    webView.settings.userAgentString = webView.settings.userAgentString + " SyncWatchApp" + (if (isTv) " SyncWatchTV" else "")
    web = webView
    // Kumandanın tuşları yalnızca odaktaki görünüme gider; WebView odakta değilse sayfa hiç duymaz.
    webView.isFocusable = true
    webView.isFocusableInTouchMode = true
    webView.post { webView.requestFocus() }
    webView.settings.mediaPlaybackRequiresUserGesture = false
    webView.setBackgroundColor(android.graphics.Color.BLACK)
    // İndirilen videoyu telefona kaydetmek için (WebView blob linkini indiremiyor).
    webView.addJavascriptInterface(SaveBridge(applicationContext), "SyncWatchNative")
    // İndirme sürerken arka planda / ekran kilitliyken devam etsin (bildirimli servis).
    webView.addJavascriptInterface(BackgroundBridge(this), "SyncWatchBg")
    // Bildirimler (Firebase): sayfa cihaz kaydını buradan alıp sunucuya bildirir.
    webView.addJavascriptInterface(PushBridge(this), "SyncWatchPush")
    // Yatay video oynarken ekranı yan çevirir, bitince telefonun kendi ayarına bırakır.
    webView.addJavascriptInterface(ScreenBridge(this), "SyncWatchScreen")
    PushService.refreshToken(applicationContext)
    // Uygulama arka plandayken sayfanın işlemi düşük öncelikli sayılıp kapatılmasın.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
    }

    // Sayfa durum çubuğunun ve alttaki gezinme çubuğunun altına girmesin;
    // klavye açılınca da sohbet kutusu klavyenin üstünde kalsın.
    // WebView kendi iç boşluğunu (padding) yok saydığı için boşluk onu saran kaba verilir.
    val content = findViewById<ViewGroup>(android.R.id.content)
    content.setBackgroundColor(android.graphics.Color.BLACK)
    ViewCompat.setOnApplyWindowInsetsListener(content) { v, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
      val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
      v.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
      WindowInsetsCompat.CONSUMED
    }
    ViewCompat.requestApplyInsets(content)

    // Tam ekran video: Tauri'nin varsayılan istemcisi tam ekranı hemen kapatıyor.
    // İstemci bu çağrıdan sonra atandığı için bir sonraki adımda sarıyoruz.
    webView.post {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val inner = webView.webChromeClient
        if (inner != null) webView.webChromeClient = FullscreenChromeClient(inner)
      }
    }
  }

  private var fullscreenView: View? = null
  private var fullscreenCallback: WebChromeClient.CustomViewCallback? = null

  private fun enterFullscreen(view: View, callback: WebChromeClient.CustomViewCallback) {
    if (fullscreenView != null) { callback.onCustomViewHidden(); return }
    fullscreenView = view
    fullscreenCallback = callback
    view.setBackgroundColor(android.graphics.Color.BLACK)
    (window.decorView as ViewGroup).addView(
      view, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
    )
    WindowCompat.getInsetsController(window, window.decorView).apply {
      systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      hide(WindowInsetsCompat.Type.systemBars())
    }
  }

  private fun exitFullscreen() {
    val view = fullscreenView ?: return
    (window.decorView as ViewGroup).removeView(view)
    fullscreenView = null
    fullscreenCallback?.onCustomViewHidden()
    fullscreenCallback = null
    WindowCompat.getInsetsController(window, window.decorView).show(WindowInsetsCompat.Type.systemBars())
  }

  /** Tauri'nin istemcisine (mikrofon izni, dosya seçme, uyarılar) dokunmadan tam ekranı ekler. */
  private inner class FullscreenChromeClient(private val inner: WebChromeClient) : WebChromeClient() {
    override fun onShowCustomView(view: View, callback: CustomViewCallback) = enterFullscreen(view, callback)
    override fun onHideCustomView() = exitFullscreen()

    override fun onPermissionRequest(request: PermissionRequest) = inner.onPermissionRequest(request)
    override fun onPermissionRequestCanceled(request: PermissionRequest) = inner.onPermissionRequestCanceled(request)
    override fun onShowFileChooser(
      webView: WebView,
      filePathCallback: ValueCallback<Array<Uri>>,
      fileChooserParams: FileChooserParams
    ): Boolean = inner.onShowFileChooser(webView, filePathCallback, fileChooserParams)
    override fun onJsAlert(view: WebView, url: String, message: String, result: JsResult): Boolean =
      inner.onJsAlert(view, url, message, result)
    override fun onJsConfirm(view: WebView, url: String, message: String, result: JsResult): Boolean =
      inner.onJsConfirm(view, url, message, result)
    override fun onJsPrompt(view: WebView, url: String, message: String, defaultValue: String?, result: JsPromptResult): Boolean =
      inner.onJsPrompt(view, url, message, defaultValue, result)
    override fun onGeolocationPermissionsShowPrompt(origin: String, callback: GeolocationPermissions.Callback) =
      inner.onGeolocationPermissionsShowPrompt(origin, callback)
    override fun onConsoleMessage(consoleMessage: ConsoleMessage): Boolean = inner.onConsoleMessage(consoleMessage)
    override fun onReceivedTitle(view: WebView, title: String?) = inner.onReceivedTitle(view, title)
    override fun onProgressChanged(view: WebView, newProgress: Int) = inner.onProgressChanged(view, newProgress)
    override fun getDefaultVideoPoster(): Bitmap? = inner.defaultVideoPoster
  }

  override fun onDestroy() {
    TransferService.stop(applicationContext)
    super.onDestroy()
  }

  /**
   * Televizyonda kumandanın Geri tuşu önce sayfaya sorulur (web/tv.js, swTvBack): açık pencereyi,
   * menüyü ya da odayı kapatır. Sayfanın yapacağı bir şey kalmadıysa uygulama arka plana geçer
   * (kapanmaz; süren indirme ve torrent devam eder).
   */
  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    if (isTv && event.keyCode == KeyEvent.KEYCODE_BACK) {
      if (event.action == KeyEvent.ACTION_UP && !event.isCanceled) tvBack()
      return true
    }
    // Yön / Tamam / medya tuşları: odak WebView'da değilse (Tauri'nin kabı, tam ekran görünümü)
    // önce odağı ona verip tuşu doğrudan sayfaya iletir.
    val w = web
    if (isTv && w != null && fullscreenView == null && !w.hasFocus() && forwardKey(event.keyCode)) {
      w.requestFocus()
      if (!w.hasFocus()) return w.dispatchKeyEvent(event)
    }
    return super.dispatchKeyEvent(event)
  }

  private fun forwardKey(code: Int): Boolean = when (code) {
    KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_DPAD_DOWN, KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_DPAD_RIGHT,
    KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER,
    KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, KeyEvent.KEYCODE_MEDIA_PLAY, KeyEvent.KEYCODE_MEDIA_PAUSE,
    KeyEvent.KEYCODE_MEDIA_FAST_FORWARD, KeyEvent.KEYCODE_MEDIA_REWIND -> true
    else -> false
  }

  override fun onResume() {
    super.onResume()
    if (isTv) web?.let { w -> w.post { w.requestFocus() } }
  }

  private fun tvBack() {
    if (fullscreenView != null) { exitFullscreen(); return }
    val w = web ?: run { moveTaskToBack(true); return }
    w.evaluateJavascript("(function(){try{return window.swTvBack&&window.swTvBack()?1:0}catch(e){return 0}})()") { r ->
      if (r != "1") moveTaskToBack(true)
    }
  }

  @Deprecated("Deprecated in Java")
  override fun onBackPressed() {
    if (fullscreenView != null) { exitFullscreen(); return }
    @Suppress("DEPRECATION")
    super.onBackPressed()
  }
}
