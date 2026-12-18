package dev.syncwatch.app

import android.app.Activity
import android.content.pm.ActivityInfo
import android.webkit.JavascriptInterface

/**
 * Sayfanın ekran yönünü değiştirmesi için köprü (SyncWatchScreen).
 * Yatay bir video başlayınca landscape(), bitince ya da kapanınca auto() çağrılır.
 */
class ScreenBridge(private val activity: Activity) {
  /** Ekranı yan çevirir; telefon iki yana da tutulabilir. */
  @JavascriptInterface
  fun landscape() {
    activity.runOnUiThread { activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE }
  }

  /** Yönü telefonun kendi döndürme ayarına geri bırakır. */
  @JavascriptInterface
  fun auto() {
    activity.runOnUiThread { activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED }
  }
}
