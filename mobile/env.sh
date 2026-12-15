# Shared by CLI and local verification. Keep SDK, caches and the AVD isolated.
export GP_TOOLS="${GP_TOOLS:-$HOME/Library/GeneralProject}"
export JAVA_HOME="${GP_JAVA_HOME:-$GP_TOOLS/jdk/Contents/Home}"
export ANDROID_HOME="$GP_TOOLS/sdk" ANDROID_USER_HOME="$GP_TOOLS/user"
export ANDROID_AVD_HOME="$ANDROID_USER_HOME/avd"
export GRADLE_USER_HOME="$GP_TOOLS/gradle-home"
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:/usr/bin:$PATH"
export ANDROID_SERIAL=emulator-5584
export ADB_MDNS_AUTO_CONNECT=0
GP_AVD=GeneralProject36
GP_PACKAGE=io.github.lexsv.generalproject
