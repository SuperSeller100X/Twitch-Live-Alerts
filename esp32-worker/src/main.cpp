#include <Arduino.h>
#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <time.h>

#include "backend_ca.h"
#include "secrets.h"

namespace {
constexpr uint32_t kPollIntervalMs = 20000;
constexpr uint32_t kWifiRetryMs = 5000;
constexpr uint32_t kWifiConnectTimeoutMs = 20000;
constexpr uint32_t kTlsClockRetryMs = 60000;
constexpr uint32_t kInitialFailureBackoffMs = 5000;
constexpr uint32_t kMaximumFailureBackoffMs = 120000;
constexpr uint32_t kHttpTimeoutMs = 15000;
constexpr time_t kMinimumSaneEpoch = 1735689600;  // 2025-01-01 UTC
constexpr size_t kResponseBufferSize = 1024;

// Fixed-size storage avoids allocating an unbounded String for an HTTP body.
char responseBody[kResponseBufferSize];
uint32_t nextPollAt = 0;
uint32_t nextWifiAttemptAt = 0;
uint32_t nextClockAttemptAt = 0;
uint32_t wifiAttemptStartedAt = 0;
bool wifiAttemptInProgress = false;
uint32_t failureBackoffMs = kInitialFailureBackoffMs;
bool ntpConfigured = false;
bool wifiWasConnected = false;
bool wifiStatusInitialized = false;
wl_status_t lastWifiStatus = WL_IDLE_STATUS;

// 503/worker_disabled is a safe idle result: auth passed but the backend did
// not start monitoring. Other failures use exponential backoff.
enum class PollResult : uint8_t { Success, WorkerDisabled, Failure };

bool hasText(const char* value) {
  return value != nullptr && value[0] != '\0';
}

bool configurationIsPresent() {
  return hasText(WIFI_SSID) && hasText(WIFI_PASSWORD) &&
         hasText(BACKEND_WORKER_TOKEN) && hasText(BACKEND_HOST) &&
         hasText(BACKEND_POLL_PATH);
}

const char* wifiStatusName(wl_status_t status) {
  switch (status) {
    case WL_IDLE_STATUS: return "idle";
    case WL_NO_SSID_AVAIL: return "network unavailable";
    case WL_SCAN_COMPLETED: return "scan complete";
    case WL_CONNECTED: return "connected";
    case WL_CONNECT_FAILED: return "connection failed";
    case WL_CONNECTION_LOST: return "connection lost";
    case WL_DISCONNECTED: return "disconnected";
    default: return "unknown";
  }
}

void logWifiStatusIfChanged() {
  const wl_status_t status = WiFi.status();
  if (!wifiStatusInitialized || status != lastWifiStatus) {
    wifiStatusInitialized = true;
    lastWifiStatus = status;
    Serial.printf("Wi-Fi status: %s\n", wifiStatusName(status));
    if (status == WL_CONNECTED) {
      Serial.printf("Wi-Fi IP: %s; RSSI: %ld dBm\n",
                    WiFi.localIP().toString().c_str(), static_cast<long>(WiFi.RSSI()));
    }
  }
}

void startWifiConnection() {
  if (!configurationIsPresent()) {
    Serial.println("Configuration incomplete; edit include/secrets.h (values are never printed).");
    nextWifiAttemptAt = millis() + kWifiRetryMs;
    return;
  }

  Serial.println("Starting Wi-Fi connection/reconnection");
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.persistent(false);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  wifiAttemptStartedAt = millis();
  wifiAttemptInProgress = true;
  nextWifiAttemptAt = wifiAttemptStartedAt + kWifiConnectTimeoutMs;
}

void maintainWifi() {
  if (WiFi.status() == WL_CONNECTED) {
    wifiAttemptInProgress = false;
    return;
  }
  const uint32_t now = millis();
  if (wifiAttemptInProgress) {
    if (now - wifiAttemptStartedAt < kWifiConnectTimeoutMs) return;
    Serial.println("Wi-Fi connection attempt timed out; will retry automatically");
    wifiAttemptInProgress = false;
    nextWifiAttemptAt = now + kWifiRetryMs;
    return;
  }
  if (static_cast<int32_t>(now - nextWifiAttemptAt) < 0) return;
  startWifiConnection();
}

bool waitForClockSync(uint32_t timeoutMs) {
  const uint32_t startedAt = millis();
  while (millis() - startedAt < timeoutMs) {
    if (WiFi.status() != WL_CONNECTED) return false;
    if (time(nullptr) >= kMinimumSaneEpoch) return true;
    delay(100);  // Yield to the ESP32 scheduler/watchdog while waiting for NTP.
  }
  return time(nullptr) >= kMinimumSaneEpoch;
}

bool ensureClockIsValid() {
  if (time(nullptr) >= kMinimumSaneEpoch) return true;
  if (WiFi.status() != WL_CONNECTED) return false;

  const uint32_t now = millis();
  if (ntpConfigured && static_cast<int32_t>(now - nextClockAttemptAt) < 0) return false;

  Serial.println("Synchronizing clock for HTTPS certificate validation");
  configTime(0, 0, "pool.ntp.org", "time.cloudflare.com");
  ntpConfigured = true;
  nextClockAttemptAt = now + kTlsClockRetryMs;
  if (!waitForClockSync(12000)) {
    Serial.println("Clock sync failed; HTTPS request withheld");
    return false;
  }
  return true;
}

const char* httpErrorName(int statusCode) {
  switch (statusCode) {
    case HTTPC_ERROR_CONNECTION_REFUSED: return "connection refused";
    case HTTPC_ERROR_SEND_HEADER_FAILED: return "failed sending HTTP headers";
    case HTTPC_ERROR_SEND_PAYLOAD_FAILED: return "failed sending request body";
    case HTTPC_ERROR_NOT_CONNECTED: return "not connected";
    case HTTPC_ERROR_CONNECTION_LOST: return "connection lost";
    case HTTPC_ERROR_NO_STREAM: return "no response stream";
    case HTTPC_ERROR_NO_HTTP_SERVER: return "invalid HTTP server response";
    case HTTPC_ERROR_TOO_LESS_RAM: return "insufficient RAM for HTTP request";
    case HTTPC_ERROR_ENCODING: return "unsupported response encoding";
    case HTTPC_ERROR_STREAM_WRITE: return "HTTP stream write failed";
    case HTTPC_ERROR_READ_TIMEOUT: return "HTTP response read timed out";
    default: return "unknown transport error";
  }
}

size_t secretLengthAt(const char* body, size_t remaining, const char* secret) {
  if (!hasText(secret)) return 0;
  const size_t secretLength = strlen(secret);
  if (secretLength == 0 || secretLength > remaining) return 0;
  return memcmp(body, secret, secretLength) == 0 ? secretLength : 0;
}

void printRedactedBody(const char* body, size_t length) {
  Serial.print("HTTP response body (secrets redacted): ");
  size_t offset = 0;
  while (offset < length) {
    const size_t remaining = length - offset;
    size_t matched = secretLengthAt(body + offset, remaining, BACKEND_WORKER_TOKEN);
    if (matched == 0) matched = secretLengthAt(body + offset, remaining, WIFI_PASSWORD);
    if (matched == 0) matched = secretLengthAt(body + offset, remaining, WIFI_SSID);
    if (matched > 0) {
      Serial.print("[REDACTED]");
      offset += matched;
    } else {
      Serial.write(static_cast<uint8_t>(body[offset++]));
    }
  }
  if (length == 0) Serial.print("<empty>");
  Serial.println();
}

// Read at most kResponseBufferSize - 1 bytes, but drain the HTTP response up
// to its declared length/timeout so the connection is closed cleanly. The API
// responses are small JSON objects; oversized bodies are explicitly marked.
bool readResponseBody(HTTPClient& http, size_t& storedLength, bool& truncated) {
  storedLength = 0;
  truncated = false;
  uint32_t totalRead = 0;
  const int expectedLength = http.getSize();
  Stream* stream = http.getStreamPtr();
  if (stream == nullptr) return false;

  const uint32_t startedAt = millis();
  while (millis() - startedAt < kHttpTimeoutMs) {
    while (stream->available() > 0) {
      const int value = stream->read();
      if (value < 0) break;
      if (storedLength + 1 < kResponseBufferSize) {
        responseBody[storedLength++] = static_cast<char>(value);
      } else {
        truncated = true;
      }
      ++totalRead;
    }

    if (expectedLength >= 0 && totalRead >= static_cast<uint32_t>(expectedLength)) break;
    if (!http.connected() && stream->available() == 0) break;
    delay(1);  // Cooperative wait; avoids a tight loop starving Wi-Fi/watchdog.
  }

  responseBody[storedLength] = '\0';
  if (expectedLength >= 0 && totalRead < static_cast<uint32_t>(expectedLength)) return false;
  return true;
}

void logScheduledAttempt(uint32_t delayMs, const char* reason) {
  Serial.printf("Poll interval: %lu s; next attempt in %lu s (%s)\n",
                static_cast<unsigned long>(kPollIntervalMs / 1000),
                static_cast<unsigned long>((delayMs + 999) / 1000), reason);

  const time_t now = time(nullptr);
  if (now >= kMinimumSaneEpoch) {
    const time_t next = now + static_cast<time_t>((delayMs + 999) / 1000);
    struct tm utcTime;
    if (gmtime_r(&next, &utcTime) != nullptr) {
      char timestamp[24];
      if (strftime(timestamp, sizeof(timestamp), "%Y-%m-%d %H:%M:%S UTC", &utcTime) > 0) {
        Serial.printf("Next poll time: %s\n", timestamp);
      }
    }
  } else {
    Serial.println("Next poll time: unavailable until clock sync");
  }
}

PollResult callBackendPoll() {
  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("Connection error: Wi-Fi is not connected");
    return PollResult::Failure;
  }
  if (!ensureClockIsValid()) return PollResult::Failure;

  Serial.println("Connecting to backend over verified HTTPS (CA and hostname validation enabled)");
  WiFiClientSecure tlsClient;
  tlsClient.setCACert(BACKEND_ROOT_CA);
  tlsClient.setTimeout(kHttpTimeoutMs / 1000);

  HTTPClient http;
  http.setConnectTimeout(kHttpTimeoutMs);
  http.setTimeout(kHttpTimeoutMs);
  http.setReuse(false);
  // Never forward the bearer credential across an HTTP redirect.
  http.setFollowRedirects(HTTPC_DISABLE_FOLLOW_REDIRECTS);

  const String url = String("https://") + BACKEND_HOST + BACKEND_POLL_PATH;
  if (!http.begin(tlsClient, url)) {
    Serial.println("HTTPS setup failed (host/path or TLS client initialization); request not sent");
    return PollResult::Failure;
  }

  http.addHeader("Content-Type", "application/json");
  http.addHeader("Authorization", String("Bearer ") + BACKEND_WORKER_TOKEN);
  http.addHeader("Cache-Control", "no-store");
  const int statusCode = http.POST("{\"device\":\"esp32\",\"firmware\":\"1.1.0\"}");

  if (statusCode < 0) {
    Serial.println("HTTP status: unavailable (no HTTP response received)");
    Serial.printf("Connection/timeout error: %s (HTTPClient code %d)\n", httpErrorName(statusCode), statusCode);
    Serial.println("TLS, timeout or connection failure; no backend JSON response was received");
    http.end();
    return PollResult::Failure;
  }

  Serial.printf("HTTP status: %d\n", statusCode);
  const int expectedLength = http.getSize();
  size_t bodyLength = 0;
  bool bodyTruncated = false;
  const bool bodyComplete = readResponseBody(http, bodyLength, bodyTruncated);
  printRedactedBody(responseBody, bodyLength);
  if (bodyTruncated) {
    Serial.printf("Response body exceeded the %u-byte diagnostic limit; output is truncated\n",
                  static_cast<unsigned>(kResponseBufferSize - 1));
  }
  if (!bodyComplete) {
    Serial.printf("Response body incomplete (received %u of %d declared bytes or timed out)\n",
                  static_cast<unsigned>(bodyLength), expectedLength);
  }
  http.end();

  JsonDocument response;
  const DeserializationError parseError = deserializeJson(response, responseBody, bodyLength);
  const char* errorCode = response["error"] | "";

  if (statusCode == 401) {
    Serial.println("Backend authentication: REJECTED (HTTP 401; token missing or invalid)");
    return PollResult::Failure;
  }
  if (statusCode == 403) {
    Serial.println("Backend authorization: DENIED (HTTP 403)");
    return PollResult::Failure;
  }
  if (statusCode == 503 && bodyComplete && !bodyTruncated && !parseError &&
      strcmp(errorCode, "worker_disabled") == 0) {
    Serial.println("Backend authentication: ACCEPTED (HTTP 503 worker_disabled)");
    Serial.println("Worker remains disabled; no Twitch polling or heartbeat was run");
    failureBackoffMs = kInitialFailureBackoffMs;
    return PollResult::WorkerDisabled;
  }
  if (statusCode == 503) {
    Serial.println("Backend returned HTTP 503, but not the recognized worker_disabled response; auth is unconfirmed");
    return PollResult::Failure;
  }
  if (statusCode < 200 || statusCode >= 300) {
    Serial.printf("Backend request failed (HTTP %d)\n", statusCode);
    return PollResult::Failure;
  }

  if (parseError || !bodyComplete || bodyTruncated) {
    Serial.println("Backend authentication likely accepted, but response JSON was invalid/incomplete; poll not confirmed");
    return PollResult::Failure;
  }

  const JsonVariantConst okValue = response["ok"];
  const JsonVariantConst checkedValue = response["channels_checked"];
  const JsonVariantConst liveValue = response["live_count"];
  const JsonVariantConst heartbeatValue = response["heartbeat_updated"];
  if (!okValue.is<bool>() || !okValue.as<bool>() ||
      !checkedValue.is<uint32_t>() || !liveValue.is<uint32_t>() ||
      !heartbeatValue.is<bool>() || !heartbeatValue.as<bool>()) {
    Serial.println("Backend did not confirm a complete poll and heartbeat; not reporting success");
    return PollResult::Failure;
  }

  Serial.println("Backend authentication: ACCEPTED (successful endpoint response)");
  Serial.println("Poll result: SUCCESS");
  Serial.printf("Channels checked: %lu\n", static_cast<unsigned long>(checkedValue.as<uint32_t>()));
  Serial.printf("Live channels detected: %lu\n", static_cast<unsigned long>(liveValue.as<uint32_t>()));
  Serial.println("Heartbeat result: UPDATED");
  failureBackoffMs = kInitialFailureBackoffMs;
  return PollResult::Success;
}

void scheduleNextAttempt(PollResult result) {
  uint32_t delayMs;
  const char* reason;
  if (result == PollResult::Success || result == PollResult::WorkerDisabled) {
    delayMs = kPollIntervalMs;
    reason = result == PollResult::WorkerDisabled ? "worker disabled; safe idle interval" : "normal interval";
    failureBackoffMs = kInitialFailureBackoffMs;
  } else {
    delayMs = failureBackoffMs;
    reason = "retry backoff";
    failureBackoffMs = min(failureBackoffMs * 2, kMaximumFailureBackoffMs);
  }
  nextPollAt = millis() + delayMs;
  logScheduledAttempt(delayMs, reason);
}
}  // namespace

void setup() {
  Serial.begin(115200);
  delay(250);
  Serial.println();
  Serial.println("ESP32 starting - Twitch Live Alerts Worker");
  Serial.printf("Configured endpoint: https://%s%s\n", BACKEND_HOST, BACKEND_POLL_PATH);
  Serial.printf("Normal poll interval: %lu seconds; HTTP timeout: %lu seconds\n",
                static_cast<unsigned long>(kPollIntervalMs / 1000),
                static_cast<unsigned long>(kHttpTimeoutMs / 1000));
  WiFi.setSleep(true);
  startWifiConnection();
  nextPollAt = millis();  // First attempt follows Wi-Fi and NTP readiness.
}

void loop() {
  maintainWifi();
  logWifiStatusIfChanged();

  if (WiFi.status() == WL_CONNECTED) {
    if (!wifiWasConnected) {
      wifiWasConnected = true;
      Serial.println("Wi-Fi connected; scheduling an immediate backend check");
      ntpConfigured = false;
      nextPollAt = millis();
    }
  } else if (wifiWasConnected) {
    wifiWasConnected = false;
    Serial.println("Wi-Fi connection lost; automatic reconnect is active");
    ntpConfigured = false;
  }

  if (WiFi.status() == WL_CONNECTED &&
      static_cast<int32_t>(millis() - nextPollAt) >= 0) {
    scheduleNextAttempt(callBackendPoll());
  }

  delay(50);  // Cooperative loop cadence; network/NTP waits also yield.
}
