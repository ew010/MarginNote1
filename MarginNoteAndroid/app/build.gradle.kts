plugins {
    id("com.android.application")
}

android {
    namespace = "com.marginnote.lite"
    compileSdk = 34
    buildToolsVersion = "34.0.0"

    defaultConfig {
        applicationId = "com.marginnote.lite"
        minSdk = 24
        targetSdk = 34
        versionCode = 9
        versionName = "3.6"
    }

    signingConfigs {
        getByName("debug") {
            storeFile = file("keystore/marginnote-debug.jks")
            storePassword = "marginnote"
            keyAlias = "marginnote"
            keyPassword = "marginnote"
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            isShrinkResources = false
            signingConfig = signingConfigs.getByName("debug")
        }
        debug {
            signingConfig = signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    androidResources {
        // 这些文件已压缩 / 已是二进制，避免二次压缩与解压开销
        noCompress += listOf("gz", "wasm", "bcmap")
    }
}

dependencies {
}
