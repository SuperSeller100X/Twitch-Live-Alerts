import { createClient } from '@supabase/supabase-js';
import { config } from './config.js';

let client = null;

export function getSupabase() {
  if (client) return client;
  client = createClient(config.supabaseUrl, config.supabaseServiceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return client;
}

/** Update the worker heartbeat row (shown in the dashboard). */
export async function updateHeartbeat({ lastPollAt, lastSuccessAt, lastError, channelsChecked, liveCount }) {
  const supabase = getSupabase();
  const patch = { updated_at: new Date().toISOString() };
  if (lastPollAt) patch.last_poll_at = lastPollAt;
  if (lastSuccessAt) patch.last_success_at = lastSuccessAt;
  if (lastError !== undefined) patch.last_error = lastError;
  if (channelsChecked !== undefined) patch.channels_checked = channelsChecked;
  if (liveCount !== undefined) patch.live_count = liveCount;
  const { error } = await supabase.from('worker_heartbeat').update(patch).eq('id', 1);
  if (error) throw error;
}
