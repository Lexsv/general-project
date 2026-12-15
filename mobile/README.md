# Android shell

The Kotlin client uses the system WebView. The configured server supplies the UI, SSE and application data. Use **Server settings** to enter an HTTPS origin with a DNS name and optional port, without a path, query or credentials. Only use your own trusted server. The app saves the origin in private preferences. Android backup is disabled. The shell shows M from VERSION. The web sidebar independently shows the running environment, F and B.

Android 13–17 are intended targets. The automated device gate covers Android 16 ARM64 only. Keep the device WebView updated. Minimum API 33, target and compile API 37, Build Tools 37.0.0, AGP 9.2.0 (built-in Kotlin), Gradle 9.4.1 and JDK 21. The debug testbed alone permits HTTP at 127.0.0.1 port 18585. The release requires system-trusted TLS. External navigation is blocked. No JS bridge, WebView file browsing, mixed content or broad storage permissions are needed. Use the system document picker for uploads. Direct same-origin PDF, JSON, CSV, Markdown and plain text downloads use a user-selected destination and a second GET without redirects. Blob exports are unsupported.

Backgrounding pauses the WebView. It does not imply Stop. Explicit Stop aborts the client fetch. When the proxy detects premature closure it destroys the upstream request and response, which signals backend cancellation for interactive operations. Destruction disposes the WebView. There is no automatic inference replay on resume or connection recovery. Network detection can lag. Already performed provider or MCP work and related charges can remain. Durable jobs and accounting keep their existing semantics.

## macOS ARM64 CLI

From the repository root, use an isolated GP_TOOLS (default ~/Library/GeneralProject). Place a verified JDK at jdk/Contents/Home or set GP_JAVA_HOME. Extract Google command-line tools under sdk/cmdline-tools/latest. After accepting the applicable SDK terms run

```sh
source mobile/env.sh
sdkmanager --sdk_root="$ANDROID_HOME" 'platforms;android-37.0' 'build-tools;37.0.0' platform-tools emulator 'system-images;android-36;default;arm64-v8a'
mobile/device.sh create
(cd mobile/android && ./gradlew :app:testDebugUnitTest :app:lint :app:assembleDebug)
```

See [Android signing](../docs/android-release-signing.md) before running `pnpm build:mobile` or `pnpm verify:mobile`. Both require the existing signing identity. The mobile gate starts its own read-only emulator. Keep it stopped before verification. Use these commands separately for manual exploration in a persistent terminal

```sh
mobile/device.sh start -no-window
mobile/device.sh wait
mobile/device.sh install "$PWD/.release/general-project-$(cat mobile/VERSION).apk"
mobile/device.sh launch
mobile/device.sh screenshot inspection
mobile/device.sh logs
mobile/device.sh stop
mobile/device.sh shutdown
```

Omit -no-window for a visible AVD. CLI tests use adb on emulator-5584 and the GeneralProject36 AVD. Only synthetic data belongs here. Screenshots and filtered GPTest Logcat are under GP_TOOLS/evidence outside Git. The HTTP fixture and negative HTTPS fixture bind only to loopback. The gate runs Gradle lint, JVM tests and host-driven UI Automator (mobile/acceptance.py). It checks the debug-only fixture client and signed package separately, including a same-certificate reinstall. A reinstall exercises replacement, not a versionCode increase.

## Interactive Mobile MCP

Optional. Review [Mobile MCP](https://github.com/mobile-next/mobile-mcp) and dependencies before changing the pin. After sourcing mobile/env.sh, install separately with `npm install --prefix "$GP_TOOLS/mobile-mcp" --ignore-scripts --save-exact @mobilenext/mobile-mcp@1.0.22`. Run mobile/agent.sh to add the scoped server to one Codex invocation, or configure another CLI stdio client with the absolute mobile/device.sh path and argument mcp. Do not launch the unrestricted package directly. The adapter uses pinned internal APIs, disables telemetry and trace logging, filters tool registration and device discovery, and checks the dedicated serial, AVD name and API before each tool. It permits discovery, screen size, UI inspection, screenshots, taps, simple text, navigation and swipes. Never expose adb or MCP over a public socket. This is exploratory QA only.
