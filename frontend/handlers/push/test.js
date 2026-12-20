// POST /api/push/test — send a real test message over every active transport.
// The response reports each transport separately so success on one channel
// never hides a failure on another; every send result is logged.
import { getSessionUser, json } from '../../lib/auth.js';
import { getSupabase } from '../../lib/supabase.js';
import { decryptFcmToken, fcmCredentialState, sendFcmNotification } from '../../lib/fcm.js';
import { sendPush } from '../../lib/push.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });
  const user = await getSessionUser(req);
  if (!user) return json(res, 401, { error: 'Not logged in' });

  const supabase = getSupabase();
  const [{ data: subs, error: subsError }, { data: fcmDevices, error: fcmError }] = await Promise.all([
    supabase.from('push_subscriptions').select('*').eq('user_id', user.id).eq('is_active', true),
    supabase.from('fcm_devices').select('*').eq('user_id', user.id).eq('is_active', true),
  ]);
  if (subsError) return json(res, 500, { error: 'Could not read notification devices.' });
  if (fcmError) console.error(`[api/push/test] fcm_devices lookup failed: ${String(fcmError.message || 'unknown').replace(/[\r\n]/g, ' ').slice(0, 160)}`);
  const androidDevices = fcmError ? [] : (fcmDevices || []);
  if (!(subs || []).length && androidDevices.length === 0) {
    return json(res, 400, { error: 'No active notification device found. Enable notifications first.' });
  }

  const payload = {
    title: 'Test notification',
    body: 'Push notifications are working. You will be alerted when a followed channel goes live.',
    icon: '/icons/icon-192.png',
    badge: '/icons/badge-72.png',
    tag: 'test-notification',
    data: { url: '/', kind: 'test', login: '', streamId: '' },
  };

  const counters = { webSent: 0, webFailed: 0, androidSent: 0, androidFailed: 0 };
  const now = new Date().toISOString();
  for (const sub of subs || []) {
    const result = await sendPush(sub, payload);
    if (result.ok) {
      counters.webSent += 1;
      console.log(`[api/push/test] web subscription ${sub.id}: sent`);
      await supabase.from('push_subscriptions').update({ last_success_at: now, last_error: null }).eq('id', sub.id);
    } else {
      counters.webFailed += 1;
      console.error(`[api/push/test] web subscription ${sub.id}: failed (${result.error}${result.expired ? ', expired' : ''})`);
      await supabase.from('push_subscriptions').update({
        last_error_at: now,
        last_error: result.error,
        is_active: result.expired ? false : sub.is_active,
      }).eq('id', sub.id);
    }
  }

  for (const device of androidDevices) {
    let result;
    try {
      const token = decryptFcmToken(device.token_ciphertext);
      result = token ? await sendFcmNotification(token, payload) : { ok: false, expired: true, errorCode: 'token_unavailable' };
    } catch (error) {
      console.error(`[api/push/test] android device ${device.id}: token decrypt failed (${String(error?.message || 'unknown').slice(0, 80)})`);
      result = { ok: false, expired: true, errorCode: 'token_unavailable' };
    }
    if (result.ok) {
      counters.androidSent += 1;
      console.log(`[api/push/test] android device ${device.id}: sent`);
      await supabase.from('fcm_devices').update({ last_success_at: now, last_error: null }).eq('id', device.id);
    } else {
      counters.androidFailed += 1;
      console.error(`[api/push/test] android device ${device.id}: failed (${result.errorCode}${result.expired ? ', expired' : ''})`);
      await supabase.from('fcm_devices').update({
        last_error_at: now,
        last_error: result.errorCode,
        is_active: result.expired ? false : device.is_active,
        token_hash: result.expired ? null : device.token_hash,
        token_ciphertext: result.expired ? null : device.token_ciphertext,
      }).eq('id', device.id);
    }
  }

  const sent = counters.webSent + counters.androidSent;
  const failed = counters.webFailed + counters.androidFailed;
  const breakdown = {
    web: { devices: (subs || []).length, sent: counters.webSent, failed: counters.webFailed },
    android: {
      devices: androidDevices.length,
      sent: counters.androidSent,
      failed: counters.androidFailed,
      credential: fcmCredentialState(),
    },
  };
  if (androidDevices.length === 0) {
    console.error('[api/push/test] No registered Android device for this user (fcm_devices empty).');
    breakdown.android.hint = 'No registered Android device — open the app once while logged in and allow notifications.';
  }
  if (sent === 0) {
    return json(res, 502, { ok: false, error: 'all_sends_failed', sent, failed, ...breakdown });
  }
  return json(res, 200, { ok: true, sent, failed, ...breakdown });
}
