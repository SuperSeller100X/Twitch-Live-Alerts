# Cloud APK Builder (self-service)

The `tla-apk-builder` Vercel project is a **self-service APK build service**.
Its website — https://twitch-live-alerts-apk.vercel.app/ — doubles as a
download page and the API documentation. Any AI agent or script can build a
debug APK of any Gradle-based Android project through it.

## How it works

- `build.sh` (repo root) runs on Vercel's build machines. It installs
  Temurin JDK 17 + the Android SDK, downloads the requested source archive,
  runs Gradle, and publishes the APK as a static download.
- `api/build.js` (repo root) is a Vercel serverless function that accepts
  build requests and creates those builds through the Vercel REST API.
- Requests carry their parameters as a shell-safe base64 blob embedded in the
  build command, so no per-build configuration is stored anywhere.

## API

### `POST https://twitch-live-alerts-apk.vercel.app/api/build`

`Content-Type: application/json`

| field | required | description |
|---|---|---|
| `source_url` | yes | https zip of the project. Hosts: github.com, gitlab.com, bitbucket.org (incl. codeload/raw subdomains) |
| `android_dir` | no | Android project dir inside the zip (default `android-app`) |
| `output_name` | no | published APK name, must end in `.apk` (default `app-debug.apk`) |
| `gradle_task` | no | Gradle task (default `assembleDebug`) |
| `app_name` | no | display name on the download page |
| `google_services_json` | no | Firebase config as a JSON object (or base64 string) |

Response `201`:

```json
{
  "ok": true,
  "build_id": "dpl_...",
  "state": "INITIALIZING",
  "poll_url": "/api/build?id=dpl_...&name=my-app.apk",
  "site_url": "https://tla-apk-builder-....vercel.app/",
  "apk_url": "https://tla-apk-builder-....vercel.app/my-app.apk"
}
```

### `GET https://twitch-live-alerts-apk.vercel.app/api/build?id=dpl_...&name=my-app.apk`

(`GET /api/build` without parameters returns this documentation as JSON.)

Response `200`: `{ ok, id, state, url, apk_url }` with
`state` one of `QUEUED | INITIALIZING | BUILDING | READY | ERROR | CANCELED`.
`apk_url` is only present when `state` is `READY`.

Example (curl):

```bash
curl -X POST https://twitch-live-alerts-apk.vercel.app/api/build \
  -H 'Content-Type: application/json' \
  -d '{"source_url":"https://github.com/you/app/archive/refs/heads/main.zip","output_name":"my-app.apk"}'
# then poll: curl 'https://twitch-live-alerts-apk.vercel.app/api/build?id=dpl_...&name=my-app.apk'
```

## Requirements for the built project

- A Gradle-based Android project with the **Gradle wrapper** (`gradlew`) at
  its root.
- Compilable as a debug APK with `./gradlew assembleDebug` (or the task you
  request). JDK 17 + Android SDK 35 are provided.
- If you pass `google_services_json`, the project should read it from
  `app/google-services.json` (standard Android/Firebase layout).

## Operator setup (once)

1. **`VERCEL_TOKEN`** — create a token at
   https://vercel.com/account/tokens and add it as an environment variable
   named `VERCEL_TOKEN` on the `tla-apk-builder` project (Vercel dashboard →
   project → Settings → Environment Variables). Without it the API answers
   `503 builder_not_configured`.
2. **`APK_BUILDER_KEY`** *(optional but recommended)* — if set, every request
   must send it in an `x-builder-key` header. Share it with the agents you
   want to allow.
3. `BUILDER_REF` *(optional)* — git ref the builds run from
   (default: this branch; switch to `main` after the PR merges).

## Costs & safety notes

- Every request starts a real build (~3–5 min on Vercel's 2-core/8 GB build
  machines). Builds are queued (Hobby plan builds one at a time). Don't let
  untrusted traffic trigger unlimited builds — use `APK_BUILDER_KEY`.
- Anyone who can reach a build's URL can download its APK; don't build
  projects containing secrets you care about.
- The builder executes the *requested project's* Gradle build in an ephemeral
  container — building untrusted code is the point of the service, but it is
  still executing untrusted code.
- Deployments expire after 30 days (Vercel setting); re-build when needed.
