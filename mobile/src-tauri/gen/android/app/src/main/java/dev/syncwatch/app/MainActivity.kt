package dev.syncwatch.app

import android.app.PendingIntent
import android.app.PictureInPictureParams
import android.app.RemoteAction
import android.app.UiModeManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.Rational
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
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.Lifecycle

class MainActivity : TauriActivity() {
  companion object {
    private const val PIP_TOGGLE = "dev.syncwatch.app.PIP_TOGGLE"
  }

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
    // Geri: Android 16 (hedef SDK 36+) onBackPressed'i artık çağırmıyor; Tauri'nin kendi
    // geri işleyicisi de yalnızca WebView "geri gidebilir" derken açık. Dokunuşsuz eklenen
    // geçmiş kayıtları atlandığı için bu çoğu zaman "hayır" oluyor ve Geri uygulamayı
    // kapatıyordu. Bu işleyici en son eklendiği için önce o çalışır ve Geri'yi her zaman
    // sayfaya sorar (web/geri.js swBack, TV'de tv.js swTvBack).
    onBackPressedDispatcher.addCallback(this, object : androidx.activity.OnBackPressedCallback(true) {
      override fun handleOnBackPressed() { if (isTv) tvBack() else phoneBack() }
    })
    // Android 13+: kenardan kaydırma doğrudan pencerenin geri dağıtıcısına gider. Tauri'nin
    // eklentisi (AppPlugin) bizden sonra eklenip WebView geçmişine göre davranıyor ve Geri
    // sayfaya hiç ulaşmadan uygulama kapanıyordu (derleme 77). En yüksek öncelikle doğrudan
    // pencereye kaydolunca her Geri önce buraya gelir.
    if (Build.VERSION.SDK_INT >= 33) {
      onBackInvokedDispatcher.registerOnBackInvokedCallback(
        android.window.OnBackInvokedDispatcher.PRIORITY_OVERLAY,
        android.window.OnBackInvokedCallback { if (isTv) tvBack() else phoneBack() },
      )
    }
    InviteReply.opened(this, intent)
    if (pipSupported) {
      ContextCompat.registerReceiver(this, pipReceiver, IntentFilter(PIP_TOGGLE), ContextCompat.RECEIVER_NOT_EXPORTED)
    }
  }

  // Bildirimdeki "Geliyorum" düğmesiyle öne gelindi: bildirimi kapat (odaya deep-link götürür).
  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    InviteReply.opened(this, intent)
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
    // Uygulamadan çıkınca video küçük pencerede oynamaya devam etsin (televizyonda yok).
    if (pipSupported) webView.addJavascriptInterface(PipBridge(this), "SyncWatchPip")
    // Uygulama içinden güncelleme: yeni APK'yı indirip kurulum ekranını açar.
    webView.addJavascriptInterface(UpdateBridge(this), "SyncWatchUpdate")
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

  // ---------- Küçük pencere (resim içinde resim) ----------
  // Sayfa (web/pip.js) video durumunu bildirir. Video oynarken kullanıcı ana ekrana dönerse
  // Android 12+ pencereyi kendiliğinden açar (setAutoEnterEnabled), daha eskilerde onUserLeaveHint açar.
  private val pipSupported: Boolean by lazy {
    Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !isTv &&
      packageManager.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)
  }
  private var pipActive = false
  private var pipPlaying = false
  private var pipW = 16
  private var pipH = 9

  private val pipReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
      if (intent.action == PIP_TOGGLE) runJs("window.swPipToggle&&window.swPipToggle()")
    }
  }

  private fun runJs(code: String) {
    val w = web ?: return
    w.post { w.evaluateJavascript(code, null) }
  }

  fun pipState(active: Boolean, playing: Boolean, width: Int, height: Int) {
    runOnUiThread {
      pipActive = active
      pipPlaying = playing
      if (width > 0 && height > 0) { pipW = width; pipH = height }
      if (pipSupported && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        try { setPictureInPictureParams(pipParams()) } catch (_: Exception) {}
      }
    }
  }

  fun pipEnter(): Boolean {
    if (!pipSupported || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false
    var ok = true
    val done = java.util.concurrent.CountDownLatch(1)
    runOnUiThread {
      ok = try { enterPictureInPictureMode(pipParams()) } catch (_: Exception) { false }
      done.countDown()
    }
    try { done.await(2, java.util.concurrent.TimeUnit.SECONDS) } catch (_: Exception) {}
    return ok
  }

  @androidx.annotation.RequiresApi(Build.VERSION_CODES.O)
  private fun pipParams(): PictureInPictureParams {
    // Android 1:2.39 ile 2.39:1 arasını kabul eder; dışındaki videolar sınıra yuvarlanır.
    var w = pipW.toLong()
    var h = pipH.toLong()
    if (w * 100 > h * 239) w = h * 239 / 100
    if (h * 100 > w * 239) h = w * 239 / 100
    val b = PictureInPictureParams.Builder()
      .setAspectRatio(Rational(w.toInt().coerceAtLeast(1), h.toInt().coerceAtLeast(1)))
    val icon = if (pipPlaying) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play
    val label = if (pipPlaying) "Durdur" else "Oynat"
    val pi = PendingIntent.getBroadcast(
      this, 0, Intent(PIP_TOGGLE).setPackage(packageName),
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    )
    b.setActions(listOf(RemoteAction(Icon.createWithResource(this, icon), label, label, pi)))
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      b.setAutoEnterEnabled(pipActive && pipPlaying)
      b.setSeamlessResizeEnabled(false)
    }
    return b.build()
  }

  override fun onUserLeaveHint() {
    super.onUserLeaveHint()
    if (pipSupported && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && Build.VERSION.SDK_INT < Build.VERSION_CODES.S &&
      pipActive && pipPlaying && !isInPictureInPictureMode) {
      try { enterPictureInPictureMode(pipParams()) } catch (_: Exception) {}
    }
  }

  override fun onPictureInPictureModeChanged(isInPictureInPictureMode: Boolean, newConfig: Configuration) {
    super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
    // Pencere kapatıldıysa (X ya da sürükleyip atma) etkinlik durdurulmuş olur: sayfa videoyu durdurur.
    val closed = !isInPictureInPictureMode && lifecycle.currentState == Lifecycle.State.CREATED
    runJs("window.swPipMode&&window.swPipMode($isInPictureInPictureMode,$closed)")
    // Küçük pencerede sayfa çizilmeye devam etsin (bkz. onPause).
    if (isInPictureInPictureMode) web?.onResume()
  }

  // Wry, etkinlik duraklayınca WebView'u da duraklatıyor (WebView.onPause). Küçük pencereye
  // geçmek de etkinliği duraklattığı için görüntü donuyor / kararıyor, yalnızca ses kalıyordu.
  // Küçük penceredeyken WebView'u hemen yeniden çalıştırırız.
  override fun onPause() {
    super.onPause()
    if (pipSupported && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && isInPictureInPictureMode) web?.onResume()
  }

  override fun onDestroy() {
    if (pipSupported) try { unregisterReceiver(pipReceiver) } catch (_: Exception) {}
    TransferService.stop(applicationContext)
    super.onDestroy()
  }

  /**
   * Televizyonda kumandanın Geri tuşu önce sayfaya sorulur (web/tv.js, swTvBack): açık pencereyi,
   * menüyü ya da odayı kapatır. Sayfanın yapacağı bir şey kalmadıysa uygulama arka plana geçer
   * (kapanmaz; süren indirme ve torrent devam eder).
   */
  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    if (event.keyCode == KeyEvent.KEYCODE_BACK) {
      if (event.action == KeyEvent.ACTION_UP && !event.isCanceled) { if (isTv) tvBack() else phoneBack() }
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

  private fun phoneBack() {
    if (fullscreenView != null) { exitFullscreen(); return }
    val w = web ?: run { moveTaskToBack(true); return }
    w.evaluateJavascript("(function(){try{return window.swBack?(window.swBack()?1:0):-1}catch(e){return -1}})()") { r ->
      when (r) {
        "1" -> {}
        "0" -> moveTaskToBack(true)
        // Sayfa henüz yüklenmedi ya da eski sayfa: geçmişe göre.
        else -> if (w.canGoBack()) w.goBack() else moveTaskToBack(true)
      }
    }
  }

  @Deprecated("Deprecated in Java")
  override fun onBackPressed() {
    if (fullscreenView != null) { exitFullscreen(); return }
    // Telefonda Geri önce sayfanın geçmişine gider (web/geri.js: pencere, sekme, ana sayfa,
    // "çıkmak için tekrar geri"). Buraya ancak sayfa bırakınca gelinir: uygulama kapanmaz,
    // arka plana geçer; süren indirme, torrent ve küçük pencere devam eder.
    if (!isTv) { moveTaskToBack(true); return }
    @Suppress("DEPRECATION")
    super.onBackPressed()
  }
}
