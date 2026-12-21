package dev.syncwatch.app

import android.webkit.JavascriptInterface

/**
 * Küçük pencere (resim içinde resim) köprüsü: SyncWatchPip (web/pip.js).
 * Sayfa video oynayıp oynamadığını ve en/boyunu bildirir; uygulamadan çıkınca
 * video oynuyorsa Android küçük pencereyi kendisi açar.
 */
class PipBridge(private val activity: MainActivity) {
  /** active: ekranda oynatılabilir bir video var; playing: şu an oynuyor. */
  @JavascriptInterface
  fun state(active: Boolean, playing: Boolean, width: Int, height: Int) {
    activity.pipState(active, playing, width, height)
  }

  /** Oynatıcıdaki düğme: hemen küçük pencereye geç. Telefon desteklemiyorsa ya da kapalıysa false. */
  @JavascriptInterface
  fun enter(): Boolean = activity.pipEnter()
}
