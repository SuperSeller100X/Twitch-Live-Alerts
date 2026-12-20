# Twitch Live Alerts — Android app

Native Android wrapper for the Twitch Live Alerts dashboard at
`https://twitch-live-alerts.vercel.app/`. The app is a WebView shell around the
dashboard (Twitch OAuth login, followed channels, preferences) plus Firebase
Cloud Messaging (FCM) so that "a followed channel went live" push
notifications show up as native Android notifications.

- Package: `com.veltryx.twitchlivealerts`
- min SDK 23 (Android 6.0), target/compile SDK 35 (Android 15)
- Kotlin 2.1.21, Android Gradle Plugin 8.10.1, Gradle 8.11.1 (wrapper included)

## Prerequisites

1. **JDK 17** (exactly 17 or newer up to 21 recommended). Easiest: install
   **Android Studio** (https://developer.android.com/studio) — it bundles a
   JDK and installs the Android SDK. On the command line, use a standalone
   Temurin/OpenJDK 17 and the Android **SDK Platform 35** + **Build-Tools**.
2. **Android SDK Platform 35.** Android Studio → Settings → SDK Manager →
   check "Android 15 (API 35)" → Apply. For CLI-only setups:
   `sdkmanager "platforms;android-35" "build-tools;35.0.0"`.
3. **Firebase project with an Android app registered** (needed for push
   notifications — see below). The project builds without it, but the app
   cannot receive alerts.

## Firebase `google-services.json` (required for notifications)

1. Go to https://console.firebase.google.com/ → Add project (or use an
   existing one).
2. Project settings → Your apps → Add app → **Android**. Use package name
   `com.veltryx.twitchlivealerts` exactly.
3. Download the generated **`google-services.json`** and place it at:

   ```
   android-app/app/google-services.json
   ```

   This file is git-ignored on purpose (it contains project identifiers) and
   must never be committed. When present, the `com.google.gms.google-services`
   plugin is applied automatically by `app/build.gradle.kts`.

4. For the **server side** to actually send the pushes, also create a service
   account (Firebase console → Project settings → Service accounts →
   Generate new private key) and set `FIREBASE_SERVICE_ACCOUNT_JSON` in the
   Vercel project / worker environment as `frontend/lib/fcm.js` expects.

Without `google-services.json` the APK still compiles and the dashboard works,
but `FcmTokenRegistrar` silently skips token registration, so no live alerts
arrive.

## Build a debug APK (fastest path)

```bash
cd android-app
./gradlew assembleDebug        # Windows: gradlew.bat assembleDebug
```

Output:

```
app/build/outputs/apk/debug/app-debug.apk
```

Install it on a phone (USB debugging or copy the file over):

```bash
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

Debug APKs are signed with the automatically generated debug keystore, so they
install directly. They are fine for personal use.

## Build a release APK (signed, installable)

Release builds are **unsigned by default** and will not install until signed.

1. Create a keystore once (keep it and the passwords safe — losing it means
   you cannot update the installed app later):

   ```bash
   keytool -genkeypair -v -keystore twitch-live-alerts.jks \
     -keyalg RSA -keysize 2048 -validity 10000 -alias tla
   ```

2. Either use Android Studio: **Build → Generate Signed App Bundle / APK →
   APK →** select the keystore → choose the `release` build type, or add a
   signing config to `app/build.gradle.kts`:

   ```kotlin
   android {
       signingConfigs {
           create("release") {
               storeFile = file("../twitch-live-alerts.jks")
               storePassword = System.getenv("TLA_STORE_PASSWORD")
               keyAlias = "tla"
               keyPassword = System.getenv("TLA_KEY_PASSWORD")
           }
       }
       buildTypes {
           release {
               signingConfig = signingConfigs.getByName("release")
               isMinifyEnabled = false
           }
       }
   }
   ```

3. Build:

   ```bash
   ./gradlew assembleRelease
   ```

   Output (signed when a signing config is set, otherwise
   `app-release-unsigned.apk` and you must sign it with `apksigner` from
   build-tools):

   ```
   app/build/outputs/apk/release/app-release.apk
   ```

Never commit the keystore (`*.jks` / `*.keystore` are git-ignored here).

## First run on the phone

1. Open **Twitch Live Alerts**, tap through to sign in with Twitch (OAuth on
   the dashboard).
2. Tap **Enable alerts / Notifications** in the toolbar and allow the
   notification permission (Android 13+).
3. The app registers its FCM token with the backend (`/api/fcm/register`) for
   the signed-in user. Revoke it any time by signing out.

## Troubleshooting

- **"SDK location not found"** — set `ANDROID_HOME` (or create
  `android-app/local.properties` with `sdk.dir=/path/to/Android/Sdk`, which is
  git-ignored).
- **Unsupported Java / class file version errors** — the build needs JDK 17+;
  point `JAVA_HOME` at a JDK 17 or run from Android Studio.
- **`What went wrong: 25.x.x.x` (bare version number)** — Gradle is running on
  a `jdk4py`-style bundled JDK (its `java -version` shows a four-part string
  such as `25.0.4.1`). Install a standard JDK 17 or 21 (Temurin), point
  `JAVA_HOME` at it, run `gradlew --stop`, and build again. Do not use Java
  24/25 with this toolchain (Gradle 8.11.1 / AGP 8.10.1 support up to 23).
- **"Java heap space" / daemon OOM** — raise `org.gradle.jvmargs=-Xmx2048m`
  in `gradle.properties` (already set to 2048 MB).
- **`google-services.json` missing** — build still succeeds (the plugin is
  applied only when the file exists); push notifications just stay disabled.
- The first `./gradlew` run downloads Gradle 8.11.1 and all dependencies from
  the network; subsequent builds work offline with the Gradle cache.

## Layout

```
app/src/main/java/com/veltryx/twitchlivealerts/
  MainActivity.kt              WebView dashboard shell + notification permission
  TwitchAlertsApp.kt           notification channel, dashboard URL constant
  push/TwitchFirebaseMessagingService.kt   shows "is LIVE" notifications
  push/FcmTokenRegistrar.kt    registers/unregisters the device with the backend
  push/InstallationStore.kt    per-installation UUID + registration memory
```
