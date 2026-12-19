# ESP32 worker API contract

## Device request

```http
POST /api/worker/poll
Authorization: Bearer <unique random device token>
Content-Type: application/json
Cache-Control: no-store

{"device":"esp32","firmware":"1.0.0"}
```

The endpoint is deliberately not a generic Supabase proxy. It accepts no user ID, table name, SQL, Twitch token, stream list, or arbitrary mutation from the device.

## Successful response

Only after the real Twitch monitor pass and Supabase heartbeat write succeed for all eligible accounts:

```json
{
  "ok": true,
  "channels_checked": 38,
  "live_count": 5,
  "heartbeat_updated": true,
  "polled_at": "2026-12-19T15:48:02.234Z"
}
```

Counts are computed from real Helix results and stored state; they are not fixtures. The API does not include tokens or private channel/user rows in the response. Full stream metadata (stream ID/title/category/viewers/thumbnail/started_at) is persisted to `followed_channels` by the trusted backend, where the existing authenticated dashboard reads it.

## Error responses

- `401 unauthorized`: token is missing or incorrect.
- `503 worker_disabled`: endpoint is installed but its explicit kill switch is off; no poll is run.
- `502 poll_incomplete` / `poll_failed`: real monitoring or heartbeat completion failed; not a success.
- `405 method_not_allowed`: only POST is accepted.

Firmware prints the HTTP status and a bounded response body (up to 1023 bytes), redacting any configured credential that appears verbatim. `401` is logged as auth rejected. `503` with exact JSON error `worker_disabled` is logged as authentication accepted / worker disabled; this response occurs before Twitch polling or heartbeat work. That safe disabled response waits for the normal 20-second interval; other network/backend failures use exponential retry backoff (5 seconds to 120 seconds). `200` is treated as a completed poll only when JSON confirms `ok: true` and `heartbeat_updated: true`.

## Backend configuration

In the existing Vercel project only:

- `ESP32_WORKER_TOKEN`: a long random, device-specific token; same value in the local ignored `include/secrets.h`.
- `ESP32_WORKER_ENABLED`: unset/`false` while Wispbyte is running; set to the exact string `true` only during an intentional worker cutover.

The handler reuses the existing server-only variables (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET`, `ENCRYPTION_KEY`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`). None are returned to or configured on the ESP32.

## Race/ownership warning

Wispbyte's current monitor and ESP32-triggered Vercel route are independent pollers; the existing `notification_history` uniqueness guard does not by itself make simultaneous push sends atomic. Therefore the explicit enable switch must remain off while Wispbyte is active. This prepared implementation intentionally leaves `worker/src/*` unchanged and does not coordinate/disable Wispbyte.
