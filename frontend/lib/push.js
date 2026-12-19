// Web Push sending (server-side only) using the `web-push` library.
import webpush from 'web-push';

let configured = false;

function configure() {
  if (configured) return;
  const publicKey = process.env.VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT;
  if (!publicKey || !privateKey || !subject) {
    throw new Error('VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT must be set.');
  }
  webpush.setVapidDetails(subject, publicKey, privateKey);
  configured = true;
}

/**
 * Send one push message to one subscription.
 * Returns { ok: true } or { ok: false, expired: boolean, error: string }.
 * Expired subscriptions (404/410) should be deactivated by the caller.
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

/** Build the standard "is LIVE" payload. */
export function buildLivePayload({ displayName, login, gameName, title, profileImageUrl, thumbnailUrl, streamId }) {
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
