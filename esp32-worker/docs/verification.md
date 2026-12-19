# Verification record

## Firmware

- Build command: `python3 -m platformio run -e esp32dev`.
- Result: **SUCCESS**; generated `.pio/build/esp32dev/firmware.bin` and linked ELF.
- PlatformIO Core 6.2.0; Espressif32 platform 6.12.0; Arduino framework package 2.0.17; ArduinoJson 7.4.3; Xtensa GCC 8.4.0.
- Build report: RAM 32,980 / 327,680 bytes = **10.1%**. Flash 602,449 / 1,310,720 bytes = **46.0%** of the selected application partition (the physical board has 4 MB total flash).
- Environment caveat: the cached framework package used by this sandbox was missing `variants/esp32`. Per instruction, no PlatformIO, Espressif platform, or Arduino framework reinstall was performed. Build reused the already-cached classic ESP32 variant directory via a temporary symlink. The project files themselves do not depend on that local path; a complete normal PlatformIO installation supplies its own variant directory.
- No serial/USB port was exposed in the sandbox; no firmware upload or on-device log capture was performed here. The user reports the physical board is already flashed, connected to Wi-Fi, and receiving HTTP 503.

## Authentication and production safety

- The deployed handler compares the bearer before checking `ESP32_WORKER_ENABLED`; `503 {"ok":false,"error":"worker_disabled"}` is only emitted after successful bearer validation and before `runEsp32Poll()` is called.
- Production kill switch remains `ESP32_WORKER_ENABLED=false`. No change to Vercel configuration was made. Wispbyte remains running and unchanged.
- User-reported ESP32 HTTP 503 is consistent with authenticated access while the worker is disabled. The old firmware did not show the response body, and no physical serial capture was available, so the exact `worker_disabled` JSON from the board is not independently verified here. The updated firmware will print the HTTP code and bounded body (with known secrets redacted) and will explicitly log auth accepted only for the exact `worker_disabled` response.
- Prior production endpoint guard checks: `/api/worker/poll` returned 401 for missing/invalid credentials; the production endpoint and health check were verified deployed. No valid token was retrieved or printed, no poll was triggered, and no authenticated 200 poll was issued.

## Source inspection (not live integration tests)

- Device request: HTTPS POST to `twitch-live-alerts.vercel.app/api/worker/poll`, `Authorization: Bearer …`, JSON content type, `Cache-Control: no-store`, small `{device, firmware}` body. Firmware uses GTS Root R1 CA trust and normal hostname validation; no insecure TLS mode or redirect credential forwarding.
- Response handling: bounded 1023-byte body buffer, HTTP status and body diagnostics, explicit parsing of `worker_disabled`, and strict 200 success requirement for `ok`, numeric counts, and `heartbeat_updated`.
- Server-side Supabase/Twitch/push code was inspected: encrypted Twitch-token refresh, paginated followed-channel sync, Helix stream lookup batched in groups of 100, viewer count and stream metadata persistence, live/offline state transitions, push gating on both user/channel settings, notification history uniqueness handling, and heartbeat write. The ESP32 does not contain Supabase service-role, Twitch or VAPID credentials.
- No Twitch API poll, Supabase mutation, heartbeat update, Web Push delivery, duplicate-notification scenario or production cutover was executed. No mock data was used.

## Reliability

- Wi-Fi reconnect: automatic reconnect plus timed retry; connection attempts time out and retry without blocking the main loop for the full association window.
- HTTPS: 15-second connect/read timeout; bounded response memory; retry backoff from 5 to 120 seconds for transport/backend failures. An intentional `worker_disabled` response schedules the normal 20-second safe-idle interval.
- NTP is required before TLS; failed sync withholds HTTPS requests. The loop and wait paths yield cooperatively. No physical long-duration outage/recovery or watchdog soak test has been performed.
