plugins { id("com.android.application") }

val productVersion = rootProject.file("../../VERSION").readText().trim()
check(productVersion == rootProject.file("../VERSION").readText().trim()) {
    "Android version differs from VERSION"
}

android {
    namespace = "io.github.lexsv.generalproject"
    compileSdk = 37
    buildToolsVersion = "37.0.0"
    defaultConfig {
        applicationId = "io.github.lexsv.generalproject"
        minSdk = 33
        targetSdk = 37
        versionName = productVersion
        versionCode = rootProject.file("../VERSION_CODE").readText().trim().toInt()
    }
    buildTypes { debug { applicationIdSuffix = ".testbed" } }
    buildFeatures { buildConfig = true }
    lint { abortOnError = true }
}

dependencies { testImplementation("junit:junit:4.13.2") }

// Gradle can only prepare an intermediate. Signing occurs after Gradle exits.
tasks.register("prepareUnsignedApk") {
    dependsOn("packageRelease")
}

tasks.configureEach {
    if (name == "assembleRelease" || name == "bundleRelease") {
        doFirst { error("Use mobile/sign-local.sh or the protected Android workflow for releases") }
    }
}
