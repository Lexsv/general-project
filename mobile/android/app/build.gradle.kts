plugins { id("com.android.application") }

android {
    namespace = "io.github.lexsv.generalproject"
    compileSdk = 37
    buildToolsVersion = "37.0.0"
    defaultConfig {
        applicationId = "io.github.lexsv.generalproject"
        minSdk = 33
        targetSdk = 37
        versionName = rootProject.file("../VERSION").readText().trim()
        versionCode = rootProject.file("../VERSION_CODE").readText().trim().toInt()
    }
    buildTypes { debug { applicationIdSuffix = ".testbed" } }
    buildFeatures { buildConfig = true }
    lint { abortOnError = true }
}

dependencies { testImplementation("junit:junit:4.13.2") }
