#pragma once

// Copy this template to secrets.h and fill in values locally.
// Do not commit/upload secrets.h or paste it into Serial Monitor.
// This is the only credential intended for the ESP32: a revocable, random
// device-specific bearer token for /api/worker/poll. Do NOT put database keys,
// Twitch client secrets, VAPID private keys, or Twitch user tokens here.
#define WIFI_SSID "YOUR_WIFI_NAME"
#define WIFI_PASSWORD "YOUR_WIFI_PASSWORD"
#define BACKEND_WORKER_TOKEN "GENERATE_A_LONG_RANDOM_DEVICE_TOKEN"

// Public endpoint configuration (not secret). The CA trust root is embedded
// separately in backend_ca.h and TLS certificate/hostname verification stays on.
#define BACKEND_HOST "twitch-live-alerts.vercel.app"
#define BACKEND_POLL_PATH "/api/worker/poll"
