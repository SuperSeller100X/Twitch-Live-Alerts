// GET /api/channels — followed channels for the current user.
import { getSessionUser, json } from '../lib/auth.js';
import { getSupabase } from '../lib/supabase.js';

export default async function handler(req, res) {
  if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed' });
  const user = await getSessionUser(req);
  if (!user) return json(res, 401, { error: 'Not logged in' });

  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('followed_channels')
    .select('*')
    .eq('user_id', user.id)
    .order('is_live', { ascending: false })
    .order('display_name', { ascending: true });
  if (error) return json(res, 500, { error: 'Failed to load channels' });

  return json(res, 200, { channels: data || [] });
}
