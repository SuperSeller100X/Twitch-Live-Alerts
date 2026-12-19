# Twitch Live Alerts — ESP32 worker controller

PlatformIO project for the classic ESP32 Dev Module (Arduino framework). It runs continuously without a PC, reconnects Wi-Fi, validates HTTPS certificates, calls the private Vercel worker endpoint, and reports confirmed poll/heartbeat results over Serial at 115200 baud.

## Security and responsibility split

The ESP32 **does not** connect directly to Supabase or Twitch. Doing so would require placing privileged or revocable Twitch/Supabase credentials on a physically accessible device. Instead:

- ESP32: Wi-Fi, clock sync, verified TLS, 20-second polling schedule, reconnect/backoff, and concise status output.
- Existing Vercel backend: Twitch token refresh/Helix calls, follow synchronization, stream transition detection, viewer/title/game persistence, Web Push delivery, and Supabase heartbeat.
- Device credential: one random, revocable bearer token that can call only the worker-poll route. It is not a Supabase/Twitch credential. It is stored in ESP32 flash, so treat it as private and rotate it if the board is lost.

This means the ESP32 is the always-on polling controller, while the privileged monitoring operation remains server-side. It never receives Twitch user tokens or the Supabase service-role key.

## Current safety state

The route is deployed to the existing Vercel Production project. `ESP32_WORKER_ENABLED` is configured as `false`; the handler checks the bearer first and returns `503 worker_disabled` before calling the polling code. The user reports that the connected ESP32 receives HTTP 503; if its response body is `{"ok":false,"error":"worker_disabled"}`, that proves the token passed the backend auth guard without running Twitch polling or updating heartbeat. The earlier firmware did not print the body, so this workspace could not independently confirm that exact response from the board; updated diagnostics now identify and display it safely. The sensitive token was not retrieved. Wispbyte remains running and unchanged. No successful real monitoring pass, push delivery, or heartbeat write has been tested.

## Hardware and software

- ESP32 Dev Module (classic ESP32-WROOM class board)
- USB data cable and a 2.4 GHz Wi-Fi network
- Cursor with PlatformIO extension (or PlatformIO Core)
- Vercel production backend changes described below

No display, SD card, TLS-bypass mode, or high-powered database credential is used. ArduinoJson is the only additional library.

## Local setup

1. Open this `esp32-worker` folder in Cursor.
2. Copy `include/secrets.example.h` to `include/secrets.h`.
3. Fill in `WIFI_SSID` and `WIFI_PASSWORD`.
4. Generate a unique token (do not use a Twitch/Supabase credential):
   ```sh
   openssl rand -hex 32
   ```
   Set the same value as `BACKEND_WORKER_TOKEN` in `include/secrets.h` and Vercel's `ESP32_WORKER_TOKEN` environment variable. The local `secrets.h` is git-ignored; do not commit it or include your populated copy in a ZIP.
5. Leave `BACKEND_HOST` as `twitch-live-alerts.vercel.app` unless you use a different existing production hostname. Do not point it to a new Vercel project.
6. Connect the board, select `esp32dev`, build, and upload:
   ```sh
   pio run -e esp32dev
   pio run -e esp32dev -t upload
   pio device monitor -b 115200
   ```
   Cursor's PlatformIO toolbar can perform the same actions.

The project uses the public GTS Root R1 CA certificate to validate the current Vercel certificate chain and hostname. NTP time sync is required before TLS is attempted. It fails closed if time sync/certificate validation fails; it does not use `setInsecure()` or print secrets. If Vercel's certificate chain changes CAs, update `include/backend_ca.h` from the new trusted root and verify its fingerprint before use.

## Backend changes already prepared in the source workspace

The source repository includes a new private route and poll implementation:

- `frontend/api/[...path].js` registers `POST /api/worker/poll`.
- `frontend/handlers/worker/poll.js` checks a bearer token with a timing-safe digest comparison and returns `503 worker_disabled` unless the explicit enable flag is set.
- `frontend/lib/esp32-poll.js` runs the actual server-side Twitch → followed_channels update → existing Web Push → worker_heartbeat path using the existing Vercel environment credentials and helpers.
- `frontend/scripts/verify-deployment.js` now checks for 15 routes (the 14 existing endpoints remain registered).

The ZIP includes the exact backend integration source snapshot under `backend-integration/frontend/`. The additive integration has been deployed to the existing `twitch-live-alerts` Vercel project (`dpl_7MQF97WFKuSimhLHvqrJkMNWgJFw`, promoted to Production). The existing production host serves `/api/health`; the poll route is present and enforces bearer auth. The worker remains disabled (`ESP32_WORKER_ENABLED=false`). No database schema migration is required; the implementation uses the existing `worker_heartbeat` row and tables.

### Vercel environment and cutover

1. Add `ESP32_WORKER_TOKEN` in the existing Vercel project's Production environment. Use the same random value as the device. Never use `SUPABASE_SERVICE_ROLE_KEY`, a Twitch secret, or a Twitch user token as this value.
2. Leave `ESP32_WORKER_ENABLED` unset or set it to `false` while Wispbyte is running.
3. Deployment verification so far: production `GET /api/health` returned `200`; production `POST /api/worker/poll` without credentials returned `401 unauthorized`. Do not submit the privileged bearer to a test tool or log it. A valid-token request has not been run; because the production feature flag is false, the expected authorized response is `503 worker_disabled`. These guard responses are not successful polls.
4. Do not turn on ESP32 polling while Wispbyte is active. When you later choose a cutover, first verify the board is online and the backend route is deployed; then stop the Wispbyte worker, set `ESP32_WORKER_ENABLED=true`, redeploy/restart as required, and verify the returned heartbeat and production dashboard. Keep Wispbyte's deploy/config available for rollback; do not delete it.
5. If poll attempts fail, the device backs off up to two minutes and retries. It does not treat an HTTP 2xx response alone as success: JSON must explicitly confirm `ok`, counts, and `heartbeat_updated: true`.

For the exact route response and behavior, see `docs/backend-api.md`.

## Serial output

Serial runs at 115200 baud. It prints Wi-Fi connection state, IP/RSSI (not SSID), HTTPS/transport errors, HTTP status, a bounded full response body (up to 1023 bytes), auth-state interpretation, retry delay, UTC next-attempt time, and successful poll/heartbeat counts. Any configured SSID, Wi-Fi password, or bearer token appearing verbatim in a response body is redacted before Serial output. No Twitch or Supabase credentials are present in firmware.

## Firmware behavior

- First poll happens after Wi-Fi and NTP are ready.
- Normal poll cadence: 20 seconds (matching the current worker default).
- Failed calls use exponential retry delay from 5 seconds to a 120-second cap.
- Wi-Fi reconnect uses Arduino's auto-reconnect plus periodic retry.
- TLS peer and host verification are enabled using the GTS Root R1 trust anchor.
- Firmware reports success only after a valid backend response confirms heartbeat persistence.
- It does not cache fake/live sample data or change frontend behavior.

## Build and hardware verification status

The updated firmware compiled and linked successfully with PlatformIO Core 6.2.0, Espressif32 6.12.0, ArduinoJson 7.4.3, and the ESP32 Dev Module target. Reported by this build: 32,980 bytes RAM used (10.1% of 327,680 bytes) and 602,449 bytes flash used (46.0% of the 1,310,720-byte application partition selected by the board configuration). The board itself has 4 MB flash; the percentage is of the selected app slot, not all 4 MB. The sandbox's cached Arduino package lacked its classic board-variant directory, so this build reused the already-cached ESP32 variant header by a temporary local symlink; no PlatformIO, platform or framework reinstall was performed. A clean build on a complete local PlatformIO install should not need that workaround.

This compile validates the changed C++ source, but does not prove it has been flashed or run on the physical board. No serial port was exposed to the build sandbox, so upload/monitor testing was not performed here. The user reports the ESP32 is already connected/flashed and receives HTTP 503; capture the new serial output to verify the exact `worker_disabled` body and auth interpretation. Do not enable polling while Wispbyte is running. Actual Twitch data, Supabase changes, notification delivery and heartbeat persistence remain untested.
