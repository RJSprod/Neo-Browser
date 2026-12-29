plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Android only installs an update signed with the same key as the app it
// replaces. The build machine supplies that key; it is never in the repository.
val keystore: String? = System.getenv("NEO_KEYSTORE")

android {
    namespace = "local.neobrowser"
    compileSdk = 36

    defaultConfig {
        applicationId = "local.neobrowser"
        minSdk = 30
        targetSdk = 35
        versionCode = (System.getenv("NEO_VERSION_CODE") ?: "1").toInt()
        versionName = "1.0.0"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }
    signingConfigs {
        if (keystore != null) {
            create("release") {
                storeFile = file(keystore)
                storePassword = System.getenv("NEO_KEYSTORE_PASSWORD")
                keyAlias = "neo"
                keyPassword = System.getenv("NEO_KEYSTORE_PASSWORD")
            }
        }
    }
    buildTypes {
        release {
            signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
        }
    }
    testBuildType = "release" // Tests the app exactly as it is installed.
    buildFeatures { buildConfig = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    // Google adds an encrypted list of libraries to every app by default.
    dependenciesInfo {
        includeInApk = false
        includeInBundle = false
    }
}

kotlin { compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17) } }

dependencies {
    implementation("androidx.webkit:webkit:1.14.0")

    testImplementation("junit:junit:4.13.2")

    androidTestImplementation("androidx.test:core:1.6.1")
    androidTestImplementation("androidx.test:runner:1.6.2")
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
    androidTestImplementation("androidx.test.uiautomator:uiautomator:2.3.0")
    androidTestImplementation("com.squareup.okhttp3:mockwebserver:4.12.0")
    androidTestImplementation("com.squareup.okhttp3:okhttp-tls:4.12.0")
}
