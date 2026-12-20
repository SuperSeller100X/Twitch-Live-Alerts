// Firebase Cloud Messaging for the worker (server-side only).
// Mirrors frontend/lib/fcm.js: same ENCRYPTION_KEY format for token_ciphertext
// and the same message shape, so TwitchFirebaseMessagingService renders the
// notification identically to web push.
import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';
import { readFileSync } from 'node:fs';
import { config } from './config.js';
import { decrypt } from './crypto.js';

const APP_NAME = 'twitch-live-alerts-worker-fcm';

function serviceAccountFromEnv() {
  const raw = config.firebaseServiceAccountJson;
  if (!raw) return null;
  try {
    // Value is either inline JSON (starts with '{') or a path to the
    // downloaded service-account JSON file.
    const account = raw.trim().startsWith('{')
      ? JSON.parse(raw)
      : JSON.parse(readFileSync(raw.trim(), 'utf8'));
    if (!account.project_id || !account.client_email || !account.private_key) return null;
    account.private_key = account.private_key.replace(/\\n/g, '\n');
    return account;
  } catch {
    return null;
  }
}

export function fcmConfigured() {
  return Boolean(serviceAccountFromEnv());
}

function messagingClient() {
  const account = serviceAccountFromEnv();
  if (!account) return null;
  const existing = getApps().find((app) => app.name === APP_NAME);
  const app = existing || initializeApp({ credential: cert(account) }, APP_NAME);
  return getMessaging(app);
}

export function decryptFcmToken(ciphertext) {
  try {
    return decrypt(ciphertext);
  } catch {
    return null;
  }
}

/** Send one live-alert notification to one device token. */
export async function sendFcmLiveAlert(token, payload) {
  let messaging;
  try {
    messaging = messagingClient();
  } catch {
    return { ok: false, expired: false, errorCode: 'fcm_configuration_invalid' };
  }
  if (!messaging) return { ok: false, expired: false, errorCode: 'fcm_not_configured' };

  const data = {
    kind: String(payload.data?.kind || 'live'),
    url: String(payload.data?.url || '/'),
    login: String(payload.data?.login || ''),
    streamId: String(payload.data?.streamId || ''),
  };
  try {
    await messaging.send({
      token,
      notification: { title: payload.title, body: payload.body },
      data,
      android: {
        priority: 'high',
        ttl: 60_000,
        notification: {
          channelId: 'twitch_live_alerts',
          tag: String(payload.tag || `live-${data.login}`),
          icon: 'ic_stat_twitch_alert',
          color: '#9146FF',
        },
      },
    });
    return { ok: true, expired: false, errorCode: null };
  } catch (error) {
    const code = typeof error?.code === 'string' ? error.code : 'fcm_send_failed';
    const expired = code === 'messaging/registration-token-not-registered' ||
      code === 'messaging/invalid-registration-token';
    return { ok: false, expired, errorCode: code.slice(0, 100) };
  }
}
