#!/bin/bash
# Cloud APK builder — runs inside the Vercel build container for the
# tla-apk-builder project (https://twitch-live-alerts-apk.vercel.app).
#
# Builds an Android debug APK from any Gradle-based Android project and
# publishes it for download. Parameters arrive as APK_PARAMS_B64 (base64 of a
# JSON object, used by the /api/build service) or as environment variables:
#   source_url                  https zip of the project (GitHub/GitLab/Bitbucket)
#   android_dir                 Android project dir inside the zip (default: android-app)
#   output_name                 published APK name, ends in .apk (default: app-debug.apk)
#   gradle_task                 Gradle task (default: assembleDebug)
#   app_name                    display name for the download page
#   google_services_json_b64    optional Firebase config (base64 of google-services.json)
set -euo pipefail
WORK="$PWD"

APK_SOURCE_URL="${APK_SOURCE_URL:-https://github.com/SuperSeller100X/Twitch-Live-Alerts/archive/refs/heads/arena/bb159b4d-twitch-live-alerts.zip}"
APK_ANDROID_DIR="${APK_ANDROID_DIR:-android-app}"
APK_OUTPUT_NAME="${APK_OUTPUT_NAME:-app-debug.apk}"
APK_GRADLE_TASK="${APK_GRADLE_TASK:-assembleDebug}"
APK_APP_NAME="${APK_APP_NAME:-Twitch Live Alerts}"
APK_GOOGLE_SERVICES_B64="${APK_GOOGLE_SERVICES_B64:-}"

if [ -n "${APK_PARAMS_B64:-}" ]; then
  eval "$(printf '%s' "$APK_PARAMS_B64" | base64 -d | python3 -c '
import json, shlex, sys
m = {
    "source_url": "APK_SOURCE_URL",
    "android_dir": "APK_ANDROID_DIR",
    "output_name": "APK_OUTPUT_NAME",
    "gradle_task": "APK_GRADLE_TASK",
    "app_name": "APK_APP_NAME",
    "google_services_json_b64": "APK_GOOGLE_SERVICES_B64",
}
try:
    d = json.load(sys.stdin)
except Exception:
    d = {}
for jk, env in m.items():
    if isinstance(d, dict) and d.get(jk) is not None:
        print(f"export {env}={shlex.quote(str(d[jk]))}")
')"
fi

# ---- Validate parameters ----
case "$APK_SOURCE_URL" in
  https://github.com/*|https://codeload.github.com/*|https://raw.githubusercontent.com/*|https://gitlab.com/*|https://bitbucket.org/*) ;;
  *) echo "ERROR: source_url must be an https URL on github.com, gitlab.com or bitbucket.org"; exit 1 ;;
esac
case "$APK_ANDROID_DIR" in ""|*[!A-Za-z0-9_./-]*|*..*) echo "ERROR: invalid android_dir"; exit 1 ;; esac
case "$APK_OUTPUT_NAME" in *.apk) ;; *) echo "ERROR: output_name must end with .apk"; exit 1 ;; esac
case "$APK_OUTPUT_NAME" in *[!A-Za-z0-9_.-]*) echo "ERROR: invalid output_name"; exit 1 ;; esac
case "$APK_GRADLE_TASK" in ""|*[!A-Za-z0-9]*) echo "ERROR: invalid gradle_task"; exit 1 ;; esac
case "$APK_APP_NAME" in ""|*[!A-Za-z0-9_.\ -]*) echo "ERROR: invalid app_name"; exit 1 ;; esac

echo "Building: source=$APK_SOURCE_URL dir=$APK_ANDROID_DIR task=$APK_GRADLE_TASK output=$APK_OUTPUT_NAME"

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

echo "=== 3/5 Fetching source ==="
curl -fsSL -o /tmp/src.zip "$APK_SOURCE_URL"
unzip -q /tmp/src.zip -d /tmp/src
SRC=$(find /tmp/src -maxdepth 1 -mindepth 1 -type d | head -1)
ANDROID_PROJECT="$SRC/$APK_ANDROID_DIR"
[ -d "$ANDROID_PROJECT" ] || { echo "ERROR: android_dir '$APK_ANDROID_DIR' not found in source"; exit 1; }
if [ -n "$APK_GOOGLE_SERVICES_B64" ]; then
  printf '%s' "$APK_GOOGLE_SERVICES_B64" | base64 -d > "$ANDROID_PROJECT/app/google-services.json"
  GS_PATH="$ANDROID_PROJECT/app/google-services.json" python3 -c '
import json, os
d = json.load(open(os.environ["GS_PATH"]))
assert "project_info" in d and "client" in d, "not a google-services.json"
'
  echo "google-services.json written"
fi

echo "=== 4/5 Building APK ($APK_GRADLE_TASK) ==="
cd "$ANDROID_PROJECT"
[ -f gradlew ] || { echo "ERROR: no gradlew in the Android project (Gradle wrapper required)"; exit 1; }
chmod +x gradlew
./gradlew "$APK_GRADLE_TASK" --no-daemon

APK_PATH="app/build/outputs/apk/debug/app-debug.apk"
if [ ! -f "$APK_PATH" ]; then
  APK_PATH=$(find app/build/outputs -name '*.apk' -type f 2>/dev/null | head -1 || true)
fi
[ -n "$APK_PATH" ] && [ -f "$APK_PATH" ] || { echo "ERROR: build produced no .apk under app/build/outputs"; exit 1; }

echo "=== 5/5 Publishing ==="
mkdir -p "$WORK/public"
cp "$APK_PATH" "$WORK/public/$APK_OUTPUT_NAME"
cat > "$WORK/public/index.html" <<'HTML'
<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>__APP_NAME__ - APK ready</title>
<style>body{font-family:system-ui,sans-serif;max-width:44rem;margin:2.5rem auto;padding:0 1rem;line-height:1.55}code,pre{background:#f4f4f5;border-radius:6px}code{padding:.15rem .35rem}pre{padding:.85rem;overflow:auto}a.btn{display:inline-block;background:#6d28d9;color:#fff;text-decoration:none;padding:.75rem 1.4rem;border-radius:8px;font-size:1.15rem;margin:.75rem 0}h2{margin-top:2.2rem}</style>
<h1>__APP_NAME__</h1>
<p><a class="btn" href="/__OUTPUT_NAME__">Download __OUTPUT_NAME__</a></p>
<p>Open this page on your Android phone, download the file, and install it.</p>
<h2>APK Build API (for AI agents &amp; scripts)</h2>
<p>This site is also a <strong>self-service APK build service</strong>. Any agent can build a debug APK of any Gradle-based Android project:</p>
<pre>POST https://twitch-live-alerts-apk.vercel.app/api/build
Content-Type: application/json

{
  "source_url": "https://github.com/you/your-app/archive/refs/heads/main.zip",
  "android_dir": "android-app",
  "output_name": "my-app.apk",
  "gradle_task": "assembleDebug",
  "app_name": "My App",
  "google_services_json": { }
}</pre>
<p>Response: <code>{ ok: true, build_id: "dpl_...", poll_url: "/api/build?id=dpl_...", apk_url: "https://.../my-app.apk" }</code></p>
<p>Poll the build: <code>GET /api/build?id=dpl_...&amp;name=my-app.apk</code> returns <code>{ state: "BUILDING" | "READY" | "ERROR", apk_url }</code>.</p>
<p>Only https URLs on github.com / gitlab.com / bitbucket.org are accepted. The project must contain a Gradle wrapper (<code>gradlew</code>). An optional <code>x-builder-key</code> header may be required by the operator.</p>
<hr>
<p><small>Built by the Twitch Live Alerts cloud APK builder.</small></p>
HTML
sed -i "s/__APP_NAME__/$APK_APP_NAME/g; s/__OUTPUT_NAME__/$APK_OUTPUT_NAME/g" "$WORK/public/index.html"
ls -la "$WORK/public"
echo "BUILD COMPLETE: $APK_OUTPUT_NAME"
