#!/bin/bash
# Cloud APK builder — runs inside the Vercel build container for the
# twitch-live-alerts-apk project. Installs a JDK + the Android SDK,
# builds app-debug.apk, and stages it for download in public/.
set -euo pipefail
WORK="$PWD"

echo "=== 1/5 Installing JDK 17 ==="
curl -fsSL -o /tmp/jdk.tar.gz "https://github.com/adoptium/temurin17-binaries/releases/download/jdk-17.0.21.1%2B2/OpenJDK17U-jdk_x64_linux_hotspot_17.0.21.1_2.tar.gz"
mkdir -p /tmp/jdk
tar -xzf /tmp/jdk.tar.gz -C /tmp/jdk --strip-components=1
export JAVA_HOME=/tmp/jdk
export PATH="$JAVA_HOME/bin:$PATH"
java -version

echo "=== 2/5 Installing Android SDK (platform 35, build-tools 35.0.0) ==="
mkdir -p /tmp/android-sdk/cmdline-tools
curl -fsSL -o /tmp/cmdtools.zip "https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip"
unzip -q /tmp/cmdtools.zip -d /tmp/android-sdk/cmdline-tools
mv /tmp/android-sdk/cmdline-tools/cmdline-tools /tmp/android-sdk/cmdline-tools/latest
export ANDROID_HOME=/tmp/android-sdk
export PATH="$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"
yes | sdkmanager --licenses > /dev/null 2>&1 || true
sdkmanager "platforms;android-35" "build-tools;35.0.0" > /dev/null
echo "SDK ready"

echo "=== 3/5 Fetching app source ==="
curl -fsSL -o /tmp/src.zip "https://github.com/SuperSeller100X/Twitch-Live-Alerts/archive/refs/heads/arena/bb159b4d-twitch-live-alerts.zip"
unzip -q /tmp/src.zip -d /tmp/src
SRC=$(find /tmp/src -maxdepth 1 -mindepth 1 -type d | head -1)
echo "Source dir: $SRC"
test -f "$SRC/android-app/app/google-services.json"
test -f "$SRC/android-app/gradlew"

echo "=== 4/5 Building APK ==="
cd "$SRC/android-app"
chmod +x gradlew
./gradlew assembleDebug --no-daemon

echo "=== 5/5 Packaging ==="
mkdir -p "$WORK/public"
cp app/build/outputs/apk/debug/app-debug.apk "$WORK/public/app-debug.apk"
cat > "$WORK/public/index.html" <<'HTML'
<!doctype html>
<meta charset="utf-8">
<title>Twitch Live Alerts - Android APK</title>
<h1>Twitch Live Alerts - Android APK</h1>
<p><a href="/app-debug.apk">Download app-debug.apk</a></p>
<p>Open this page on your Android phone, download the file, and install it.</p>
HTML
ls -la "$WORK/public"
echo "BUILD COMPLETE"
