# Backend patch snapshot

These are the exact source files added/modified in the workspace for the ESP32 route. Apply them to the existing repository's `frontend/` directory (overwrite the router and verification script with these versions; add the handler and poll library). Existing 14 API paths remain registered; `worker/poll` is additive. Then run `npm run build` in `frontend/` and deploy to the existing `twitch-live-alerts` Vercel project.

Set `ESP32_WORKER_TOKEN` in Vercel. Keep `ESP32_WORKER_ENABLED` unset/false until Wispbyte has been intentionally stopped for cutover. The endpoint returns `503 worker_disabled` while off. Do not configure database, Twitch, or VAPID secrets in firmware.
