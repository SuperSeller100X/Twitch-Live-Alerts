// POST /api/fcm/unregister — idempotently disable this installation for the
// authenticated user. The secret FCM token is cleared from the row.
import { getSessionUser, json, readJsonBody } from '../../lib/auth.js';
import { getSupabase } from '../../lib/supabase.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return json(res, 405, { ok: false, error: 'method_not_allowed' });
  }
  const user = await getSessionUser(req);
  if (!user) return json(res, 401, { ok: false, error: 'not_logged_in' });

  let body;
  try { body = await readJsonBody(req); }
  catch { return json(res, 400, { ok: false, error: 'invalid_json' }); }
  const installationId = typeof body?.installation_id === 'string' ? body.installation_id : '';
  if (!UUID_RE.test(installationId)) {
    return json(res, 400, { ok: false, error: 'invalid_installation_id' });
  }

  const { error } = await getSupabase().from('fcm_devices').update({
    is_active: false,
    token_hash: null,
    token_ciphertext: null,
    last_error: null,
    updated_at: new Date().toISOString(),
  }).eq('user_id', user.id).eq('installation_id', installationId);
  if (error) return json(res, 500, { ok: false, error: 'unregistration_failed' });
  return json(res, 200, { ok: true, unregistered: true });
}
