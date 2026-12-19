// GET /api/auth/me — current user + dashboard summary stats.
import { getSessionUser, json } from '../../lib/auth.js';
import { getSupabase } from '../../lib/supabase.js';

export default async function handler(req, res) {
  if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed' });
  const user = await getSessionUser(req);
  if (!user) return json(res, 401, { error: 'Not logged in' });

  const supabase = getSupabase();
  const [{ count: totalFollowed }, { count: liveCount }, { count: pushCount }, { count: fcmCount, error: fcmCountError }] = await Promise.all([
    supabase.from('followed_channels').select('id', { count: 'exact', head: true }).eq('user_id', user.id),
    supabase.from('followed_channels').select('id', { count: 'exact', head: true }).eq('user_id', user.id).eq('is_live', true),
    supabase.from('push_subscriptions').select('id', { count: 'exact', head: true }).eq('user_id', user.id).eq('is_active', true),
    supabase.from('fcm_devices').select('id', { count: 'exact', head: true }).eq('user_id', user.id).eq('is_active', true),
  ]);
  // Preserve dashboard availability before the additive migration is applied.
  const activeFcmDevices = fcmCountError ? 0 : (fcmCount || 0);

  return json(res, 200, {
    user: {
      id: user.id,
      twitch_id: user.twitch_id,
      twitch_login: user.twitch_login,
      display_name: user.display_name,
      profile_image_url: user.profile_image_url,
      notifications_enabled: user.notifications_enabled,
      needs_reauth: user.needs_reauth,
      last_twitch_check_at: user.last_twitch_check_at,
      last_followed_sync_at: user.last_followed_sync_at,
    },
    stats: {
      total_followed: totalFollowed || 0,
      live_now: liveCount || 0,
      push_subscriptions: pushCount || 0,
      fcm_devices: activeFcmDevices,
    },
  });
}
