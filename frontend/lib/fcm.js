// Server-only Firebase Cloud Messaging support. Service-account credentials
// are read only from Vercel's encrypted environment and never returned/logged.
import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getMessaging } from 'firebase-admin/messaging';
import { createHash } from 'node:crypto';
import { decrypt, encrypt } from './crypto.js';

const APP_NAME = 'twitch-live-alerts-fcm';

let credentialProblemLogged = false;
function logCredentialProblem(message) {
  if (credentialProblemLogged) return;
  credentialProblemLogged = true;
  console.error(`[fcm] ${message}`);
}

export function hashFcmToken(token) {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

function serviceAccountFromEnv() {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!raw) return null;
  let account;
  try {
    account = JSON.parse(raw);
  } catch {
    logCredentialProblem('FIREBASE_SERVICE_ACCOUNT_JSON is set but is not valid JSON. Paste the entire downloaded service-account file.');
    throw new Error('firebase_credentials_invalid');
  }
  if (!account.project_id || !account.client_email || !account.private_key) {
    logCredentialProblem('FIREBASE_SERVICE_ACCOUNT_JSON is missing project_id/client_email/private_key.');
    throw new Error('firebase_credentials_invalid');
  }
  account.private_key = account.private_key.replace(/\\n/g, '\n');
  return account;
}

function messagingClient() {
  const account = serviceAccountFromEnv();
  if (!account) return null;
  try {
    const existing = getApps().find((app) => app.name === APP_NAME);
    const app = existing || initializeApp({ credential: cert(account) }, APP_NAME);
    return getMessaging(app);
  } catch (error) {
    logCredentialProblem(`Firebase Admin initialization failed: ${String(error?.message || 'unknown').slice(0, 120)}`);
    throw new Error('firebase_credentials_invalid');
  }
}

export function fcmServerConfigured() {
  try { return Boolean(serviceAccountFromEnv()); }
  catch { return false; }
}

/** 'ok' | 'missing' | 'invalid' — safe to expose in API responses and logs. */
export function fcmCredentialState() {
  if (!process.env.FIREBASE_SERVICE_ACCOUNT_JSON) return 'missing';
  try { return serviceAccountFromEnv() ? 'ok' : 'missing'; }
  catch { return 'invalid'; }
}

export function encryptFcmToken(token) {
  return encrypt(token);
}

export function decryptFcmToken(ciphertext) {
  return decrypt(ciphertext);
}

/** Send a real Android notification; return only a safe Firebase error code. */
export async function sendFcmNotification(token, payload) {
  let messaging;
  try {
    messaging = messagingClient();
  } catch {
    return { ok: false, expired: false, errorCode: 'fcm_configuration_invalid' };
  }
  if (!messaging) {
    logCredentialProblem('Send attempted but FIREBASE_SERVICE_ACCOUNT_JSON is not set.');
    return { ok: false, expired: false, errorCode: 'fcm_not_configured' };
  }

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
    console.error(`[fcm] send failed: ${code}${expired ? ' (token expired; device will be deactivated)' : ''}`);
    return { ok: false, expired, errorCode: code.slice(0, 100) };
  }
}
