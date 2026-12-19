// POST /api/channels/refresh — re-sync followed channels from Twitch.
import { getSessionUser, json } from '../../lib/auth.js';
import { ensureValidToken } from '../../lib/twitch.js';
import { syncFollowedChannels } from '../../lib/follow-sync.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });
  const user = await getSessionUser(req);
  if (!user) return json(res, 401, { error: 'Not logged in' });

  try {
    const accessToken = await ensureValidToken(user);
    if (!accessToken) {
      return json(res, 401, { error: 'Twitch session expired. Please log in again.', needs_reauth: true });
    }
    const result = await syncFollowedChannels(user, accessToken);
    return json(res, 200, { ok: true, followed_count: result.followedCount, synced_at: result.syncedAt });
  } catch (err) {
    console.error('[channels/refresh] Twitch follows sync failed', {
      code: err.code || null,
      status: err.status || null,
      message: err.message,
    });
    if (err.code === 'TWITCH_UNAUTHORIZED') {
      return json(res, 401, { error: 'Twitch token expired. Please log in again.', needs_reauth: true });
    }
    if (err.code === 'TWITCH_RATE_LIMITED') {
      return json(res, 429, { error: 'Twitch is rate limiting requests. Please retry shortly.' });
    }
    return json(res, 502, { error: 'Failed to sync followed channels from Twitch.' });
  }
}
