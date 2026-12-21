# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile
# Sayfanın çağırdığı köprü (SyncWatchNative): küçültmede adları korunsun.
-keepclassmembers class dev.syncwatch.app.SaveBridge {
    @android.webkit.JavascriptInterface <methods>;
}
-keepclassmembers class dev.syncwatch.app.PushBridge {
    @android.webkit.JavascriptInterface <methods>;
}
-keepclassmembers class dev.syncwatch.app.BackgroundBridge {
    @android.webkit.JavascriptInterface <methods>;
}
-keepclassmembers class dev.syncwatch.app.ScreenBridge {
    @android.webkit.JavascriptInterface <methods>;
}
-keepclassmembers class dev.syncwatch.app.PipBridge {
    @android.webkit.JavascriptInterface <methods>;
}
-keepclassmembers class dev.syncwatch.app.UpdateBridge {
    @android.webkit.JavascriptInterface <methods>;
}
