// POST /api/push/subscribe — store a Web Push subscription for the user.
// Body: the PushSubscription JSON ({ endpoint, keys: { p256dh, auth }, ... })
import { getSessionUser, json, readJsonBody } from '../../lib/auth.js';
import { getSupabase } from '../../lib/supabase.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });
  const user = await getSessionUser(req);
  if (!user) return json(res, 401, { error: 'Not logged in' });

  let body;
  try { body = await readJsonBody(req); } catch { return json(res, 400, { error: 'Invalid JSON' }); }
  const endpoint = body?.endpoint;
  const p256dh = body?.keys?.p256dh;
  const auth = body?.keys?.auth;
  if (!endpoint || !p256dh || !auth) {
    return json(res, 400, { error: 'Invalid push subscription: endpoint, keys.p256dh and keys.auth are required.' });
  }

  const supabase = getSupabase();
  const { error } = await supabase.from('push_subscriptions').upsert(
    {
      user_id: user.id,
      endpoint,
      p256dh,
      auth,
      user_agent: req.headers['user-agent'] || null,
      is_active: true,
      last_error: null,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'endpoint' }
  );
  if (error) return json(res, 500, { error: 'Failed to save push subscription.' });

  return json(res, 200, { ok: true });
}
