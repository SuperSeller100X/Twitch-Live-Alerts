// POST /api/push/test — send a test push to all of the user's subscriptions.
import { getSessionUser, json } from '../../lib/auth.js';
import { getSupabase } from '../../lib/supabase.js';
import { sendPush } from '../../lib/push.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });
  const user = await getSessionUser(req);
  if (!user) return json(res, 401, { error: 'Not logged in' });

  const supabase = getSupabase();
  const { data: subs } = await supabase
    .from('push_subscriptions')
    .select('*')
    .eq('user_id', user.id)
    .eq('is_active', true);

  if (!subs || subs.length === 0) {
    return json(res, 400, { error: 'No active push subscription found. Enable notifications first.' });
  }

  const payload = {
    title: 'Test notification',
    body: 'Push notifications are working. You will be alerted when a followed channel goes live.',
    icon: '/icons/icon-192.png',
    badge: '/icons/badge-72.png',
    tag: 'test-notification',
    data: { url: '/', kind: 'test' },
  };

  let sent = 0;
  let failed = 0;
  for (const sub of subs) {
    const result = await sendPush(sub, payload);
    if (result.ok) {
      sent += 1;
      await supabase.from('push_subscriptions').update({ last_success_at: new Date().toISOString(), last_error: null }).eq('id', sub.id);
    } else {
      failed += 1;
      await supabase.from('push_subscriptions').update({
        last_error_at: new Date().toISOString(),
        last_error: result.error,
        is_active: result.expired ? false : sub.is_active,
      }).eq('id', sub.id);
    }
  }

  return json(res, 200, { ok: sent > 0, sent, failed });
}
