// POST /api/preferences — global notification on/off switch.
// Body: { notifications_enabled: true|false }
import { getSessionUser, json, readJsonBody } from '../lib/auth.js';
import { getSupabase } from '../lib/supabase.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });
  const user = await getSessionUser(req);
  if (!user) return json(res, 401, { error: 'Not logged in' });

  let body;
  try { body = await readJsonBody(req); } catch { return json(res, 400, { error: 'Invalid JSON' }); }
  if (typeof body?.notifications_enabled !== 'boolean') {
    return json(res, 400, { error: 'notifications_enabled (boolean) is required.' });
  }

  const supabase = getSupabase();
  const { error } = await supabase
    .from('users')
    .update({ notifications_enabled: body.notifications_enabled })
    .eq('id', user.id);
  if (error) return json(res, 500, { error: 'Failed to update preferences.' });

  return json(res, 200, { ok: true, notifications_enabled: body.notifications_enabled });
}
