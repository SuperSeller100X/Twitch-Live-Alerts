// GET /api/status — dashboard data: worker heartbeat + recent notifications.
import { getSessionUser, json } from '../lib/auth.js';
import { getSupabase } from '../lib/supabase.js';

export default async function handler(req, res) {
  if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed' });
  const user = await getSessionUser(req);
  if (!user) return json(res, 401, { error: 'Not logged in' });

  const supabase = getSupabase();
  const [{ data: heartbeat }, { data: recent }] = await Promise.all([
    supabase.from('worker_heartbeat').select('*').eq('id', 1).maybeSingle(),
    supabase
      .from('notification_history')
      .select('id, title, body, url, status, sent_at, twitch_channel_id')
      .eq('user_id', user.id)
      .order('sent_at', { ascending: false })
      .limit(10),
  ]);

  return json(res, 200, {
    worker: heartbeat || null,
    recent_notifications: recent || [],
  });
}
