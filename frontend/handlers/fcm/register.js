// POST /api/fcm/register — bind a native Android FCM token to the current
// Twitch-cookie session. The token is encrypted at rest; never log it.
import { getSessionUser, json, readJsonBody } from '../../lib/auth.js';
import { getSupabase } from '../../lib/supabase.js';
import { encryptFcmToken, fcmCredentialState, fcmServerConfigured, hashFcmToken } from '../../lib/fcm.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return json(res, 405, { ok: false, error: 'method_not_allowed' });
  }
  const user = await getSessionUser(req);
  if (!user) return json(res, 401, { ok: false, error: 'not_logged_in' });
  if (!fcmServerConfigured()) {
    const credential = fcmCredentialState();
    console.error(`[api/fcm/register] rejected: FIREBASE_SERVICE_ACCOUNT_JSON is ${credential === 'missing' ? 'not set' : 'invalid'} on this deployment.`);
    return json(res, 503, { ok: false, error: 'fcm_not_configured', credential });
  }

  let body;
  try { body = await readJsonBody(req); }
  catch { return json(res, 400, { ok: false, error: 'invalid_json' }); }

  const token = typeof body?.token === 'string' ? body.token.trim() : '';
  const installationId = typeof body?.installation_id === 'string' ? body.installation_id : '';
  if (token.length < 80 || token.length > 4096 || /[\r\n\0]/.test(token)) {
    return json(res, 400, { ok: false, error: 'invalid_fcm_token' });
  }
  if (!UUID_RE.test(installationId)) {
    return json(res, 400, { ok: false, error: 'invalid_installation_id' });
  }

  try {
    const supabase = getSupabase();
    const { error } = await supabase.from('fcm_devices').upsert({
      installation_id: installationId,
      user_id: user.id,
      token_hash: hashFcmToken(token),
      token_ciphertext: encryptFcmToken(token),
      platform: 'android',
      app_version: typeof body.app_version === 'string' ? body.app_version.slice(0, 32) : null,
      user_agent: req.headers['user-agent'] ? String(req.headers['user-agent']).slice(0, 512) : null,
      is_active: true,
      last_error: null,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'installation_id' });
    if (error) throw error;
    console.log(`[api/fcm/register] Android device ${installationId} registered.`);
    return json(res, 200, { ok: true, registered: true });
  } catch (error) {
    // Log the failure reason (never the token or credential contents).
    console.error(`[api/fcm/register] Registration failed: ${String(error?.message || 'unknown').replace(/[\r\n]/g, ' ').slice(0, 200)}`);
    return json(res, 500, { ok: false, error: 'registration_failed' });
  }
}
