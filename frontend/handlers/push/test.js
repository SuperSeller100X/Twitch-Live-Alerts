// POST /api/push/test — send a real test message over every active transport.
import { getSessionUser, json } from '../../lib/auth.js';
import { getSupabase } from '../../lib/supabase.js';
import { decryptFcmToken, sendFcmNotification } from '../../lib/fcm.js';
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
  // The additive table may not exist until the migration is applied. Existing
  // web push remains usable during that rollout window.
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

  let sent = 0;
  let failed = 0;
  const now = new Date().toISOString();
  for (const sub of subs || []) {
    const result = await sendPush(sub, payload);
    if (result.ok) {
      sent += 1;
      await supabase.from('push_subscriptions').update({ last_success_at: now, last_error: null }).eq('id', sub.id);
    } else {
      failed += 1;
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
    } catch {
      result = { ok: false, expired: true, errorCode: 'token_unavailable' };
    }
    if (result.ok) {
      sent += 1;
      await supabase.from('fcm_devices').update({ last_success_at: now, last_error: null }).eq('id', device.id);
    } else {
      failed += 1;
      await supabase.from('fcm_devices').update({
        last_error_at: now,
        last_error: result.errorCode,
        is_active: result.expired ? false : device.is_active,
        token_hash: result.expired ? null : device.token_hash,
        token_ciphertext: result.expired ? null : device.token_ciphertext,
      }).eq('id', device.id);
    }
  }

  return json(res, 200, { ok: sent > 0, sent, failed });
}
