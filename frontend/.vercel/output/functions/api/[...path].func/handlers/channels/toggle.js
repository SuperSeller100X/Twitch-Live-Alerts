// POST /api/channels/toggle — enable/disable notifications for one channel.
// Body: { channel_id: "<followed_channels.id>", notifications_enabled: true|false }
import { getSessionUser, json, readJsonBody } from '../../lib/auth.js';
import { getSupabase } from '../../lib/supabase.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });
  const user = await getSessionUser(req);
  if (!user) return json(res, 401, { error: 'Not logged in' });

  let body;
  try { body = await readJsonBody(req); } catch { return json(res, 400, { error: 'Invalid JSON' }); }
  const { channel_id, notifications_enabled } = body || {};
  if (!channel_id || typeof notifications_enabled !== 'boolean') {
    return json(res, 400, { error: 'channel_id and boolean notifications_enabled are required.' });
  }

  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('followed_channels')
    .update({ notifications_enabled })
    .eq('id', channel_id)
    .eq('user_id', user.id)
    .select('id, notifications_enabled')
    .maybeSingle();
  if (error) return json(res, 500, { error: 'Failed to update channel preference.' });
  if (!data) return json(res, 404, { error: 'Channel not found.' });

  return json(res, 200, { ok: true, channel: data });
}
