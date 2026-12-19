// POST /api/push/unsubscribe — remove a push subscription.
// Body: { endpoint: "<subscription endpoint>" }
import { getSessionUser, json, readJsonBody } from '../../lib/auth.js';
import { getSupabase } from '../../lib/supabase.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });
  const user = await getSessionUser(req);
  if (!user) return json(res, 401, { error: 'Not logged in' });

  let body;
  try { body = await readJsonBody(req); } catch { return json(res, 400, { error: 'Invalid JSON' }); }
  if (!body?.endpoint) return json(res, 400, { error: 'endpoint is required.' });

  const supabase = getSupabase();
  const { error } = await supabase
    .from('push_subscriptions')
    .delete()
    .eq('user_id', user.id)
    .eq('endpoint', body.endpoint);
  if (error) return json(res, 500, { error: 'Failed to remove push subscription.' });

  return json(res, 200, { ok: true });
}
