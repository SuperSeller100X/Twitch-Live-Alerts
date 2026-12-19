// Single Vercel Serverless Function for every public API URL.
// This keeps the Hobby deployment below its 12-function limit while preserving
// the existing endpoint paths and handler implementations under /handlers.
import { json } from '../lib/auth.js';
import authMe from '../handlers/auth/me.js';
import authLogout from '../handlers/auth/logout.js';
import twitchLogin from '../handlers/auth/twitch/login.js';
import twitchCallback from '../handlers/auth/twitch/callback.js';
import channels from '../handlers/channels.js';
import channelsRefresh from '../handlers/channels/refresh.js';
import channelsToggle from '../handlers/channels/toggle.js';
import health from '../handlers/health.js';
import preferences from '../handlers/preferences.js';
import pushSubscribe from '../handlers/push/subscribe.js';
import pushTest from '../handlers/push/test.js';
import pushUnsubscribe from '../handlers/push/unsubscribe.js';
import vapidPublicKey from '../handlers/push/vapid-public-key.js';
import status from '../handlers/status.js';
import workerPoll from '../handlers/worker/poll.js';
import fcmRegister from '../handlers/fcm/register.js';
import fcmUnregister from '../handlers/fcm/unregister.js';

export const ROUTES = Object.freeze({
  'auth/me': authMe,
  'auth/logout': authLogout,
  'auth/twitch/login': twitchLogin,
  'auth/twitch/callback': twitchCallback,
  channels,
  'channels/refresh': channelsRefresh,
  'channels/toggle': channelsToggle,
  health,
  preferences,
  'push/subscribe': pushSubscribe,
  'push/test': pushTest,
  'push/unsubscribe': pushUnsubscribe,
  'push/vapid-public-key': vapidPublicKey,
  status,
  'worker/poll': workerPoll,
  'fcm/register': fcmRegister,
  'fcm/unregister': fcmUnregister,
});

export default async function handler(req, res) {
  const requestUrl = new URL(req.url || '/', 'http://vercel.local');
  // The vercel.json splat rewrite sends nested API URLs to this one function
  // and carries the original path in ?path= while retaining query parameters
  // such as Twitch's OAuth code/state.
  let rewrittenPath = req.query?.path ?? req.query?.['...path'] ?? requestUrl.searchParams.get('path') ?? requestUrl.searchParams.get('...path');
  if (Array.isArray(rewrittenPath)) rewrittenPath = rewrittenPath.join('/');
  let route = typeof rewrittenPath === 'string' && rewrittenPath
    ? rewrittenPath.replace(/^\/+/, '')
    : requestUrl.pathname.replace(/^\/api\/?/, '');
  route = route.replace(/^api\//, '').replace(/\/+$/, '');
  const endpoint = ROUTES[route];
  if (!endpoint) return json(res, 404, { error: 'API route not found.' });

  try {
    return await endpoint(req, res);
  } catch (err) {
    console.error(`[api/${route}]`, err);
    return json(res, 500, { error: 'Internal server error.' });
  }
}
