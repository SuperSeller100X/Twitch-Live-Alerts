// POST /api/auth/logout — destroys the session and clears the cookie.
// Native Android optionally supplies its installation_id so FCM is disabled
// for this device before the authenticated session is removed.
import { clearSessionCookie, destroySession, getSessionUser, json, readJsonBody } from '../../lib/auth.js';
import { getSupabase } from '../../lib/supabase.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export default async function handler(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });

  let body = {};
  try { body = await readJsonBody(req); } catch { /* preserve logout even if optional body is malformed */ }
  const installationId = typeof body?.installation_id === 'string' ? body.installation_id : '';
  const user = installationId && UUID_RE.test(installationId) ? await getSessionUser(req) : null;
  if (user) {
    try {
      await getSupabase().from('fcm_devices').update({
        is_active: false,
        token_hash: null,
        token_ciphertext: null,
        last_error: null,
        updated_at: new Date().toISOString(),
      }).eq('user_id', user.id).eq('installation_id', installationId);
    } catch {
      // Logout must still succeed if the optional FCM migration is not installed.
      console.error('[api/auth/logout] Optional FCM cleanup failed; session logout continues.');
    }
  }

  await destroySession(req);
  res.setHeader('Set-Cookie', clearSessionCookie());
  return json(res, 200, { ok: true });
}
