// Web Push sending for the worker (server-side only).
import webpush from 'web-push';
import { config } from './config.js';

let configured = false;

function configure() {
  if (configured) return;
  webpush.setVapidDetails(config.vapidSubject, config.vapidPublicKey, config.vapidPrivateKey);
  configured = true;
}

/**
 * Send one push message to one subscription.
 * Returns { ok: true } or { ok: false, expired: boolean, error: string }.
 */
export async function sendPush(subscription, payload) {
  configure();
  try {
    await webpush.sendNotification(
      {
        endpoint: subscription.endpoint,
        keys: { p256dh: subscription.p256dh, auth: subscription.auth },
      },
      JSON.stringify(payload),
      { TTL: 60, urgency: 'high', topic: payload.tag || undefined }
    );
    return { ok: true };
  } catch (err) {
    const status = err.statusCode || err.status || 0;
    const expired = status === 404 || status === 410;
    return { ok: false, expired, error: `${status || 'network'}: ${err.message || 'push failed'}` };
  }
}

/** Build the standard "is LIVE" payload (must match frontend/lib/push.js). */
export function buildLivePayload({ displayName, login, gameName, profileImageUrl, thumbnailUrl, streamId }) {
  const url = `https://www.twitch.tv/${login}`;
  return {
    title: `${displayName || login} is LIVE!`,
    body: gameName ? `Playing ${gameName} — click to watch` : 'Click to watch the stream',
    icon: '/icons/icon-192.png',
    badge: '/icons/badge-72.png',
    image: thumbnailUrl || profileImageUrl || undefined,
    tag: `live-${login}`,
    renotify: true,
    data: { url, login, streamId: streamId || null, kind: 'live' },
  };
}
