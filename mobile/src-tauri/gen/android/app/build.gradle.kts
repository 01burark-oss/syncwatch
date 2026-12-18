import java.util.Properties
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("rust")
}

val tauriProperties = Properties().apply {
    val propFile = file("tauri.properties")
    if (propFile.exists()) {
        propFile.inputStream().use { load(it) }
    }
}

android {
    compileSdk = 37
    namespace = "dev.syncwatch.app"
    defaultConfig {
        manifestPlaceholders["usesCleartextTraffic"] = "false"
        applicationId = "dev.syncwatch.app"
        minSdk = 24
        targetSdk = 37
        // CI'da her derleme bir öncekinden büyük numara alsın ki üstüne kurulabilsin.
        val ciBuild = System.getenv("VERSION_CODE")?.toIntOrNull()
        versionCode = if (ciBuild != null) 1_000_000 + ciBuild else tauriProperties.getProperty("tauri.android.versionCode", "1").toInt()
        versionName = if (ciBuild != null) "1.0.$ciBuild" else tauriProperties.getProperty("tauri.android.versionName", "1.0")
    }
    // Sabit imza anahtarı: yeni APK eskisinin üstüne kurulsun diye her derlemede aynı anahtar.
    // Mağazaya çıkmayan, elden kurulan kişisel bir uygulama olduğu için anahtar repoda duruyor.
    signingConfigs {
        create("syncwatch") {
            storeFile = file("../../../../syncwatch.keystore")
            storePassword = "syncwatch"
            keyAlias = "syncwatch"
            keyPassword = "syncwatch"
        }
    }
    buildTypes {
        getByName("debug") {
            manifestPlaceholders["usesCleartextTraffic"] = "true"
            isDebuggable = true
            isJniDebuggable = true
            isMinifyEnabled = false
            packaging {
                jniLibs.keepDebugSymbols.add("*/arm64-v8a/*.so")
                jniLibs.keepDebugSymbols.add("*/armeabi-v7a/*.so")
                jniLibs.keepDebugSymbols.add("*/x86/*.so")
                jniLibs.keepDebugSymbols.add("*/x86_64/*.so")
            }
        }
        getByName("release") {
            signingConfig = signingConfigs.getByName("syncwatch")
            optimization {
               enable = true
            }
            proguardFiles(
                *fileTree(".") {
                  include("**/*.pro")
                  exclude("build/**")
                }.files.toTypedArray()
            )
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }
    buildFeatures {
        buildConfig = true
    }
}

kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_1_8
    }
}

rust {
    rootDirRel = "../../../"
}

dependencies {
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.lifecycle:lifecycle-process:2.10.0")
    // Bildirimler. google-services eklentisi yerine ayarlar res/values/firebase.xml'de durur.
    implementation("com.google.firebase:firebase-messaging:24.1.0")
    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test.ext:junit:1.1.4")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.5.0")
}

apply(from = file("tauri.build.gradle.kts"))
