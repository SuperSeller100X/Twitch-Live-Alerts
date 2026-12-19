// Shared, real Twitch follows synchronization used by OAuth callback and the
// authenticated dashboard refresh route. The worker has an equivalent DB-side
// sync so it can recover after a restart.
import { getSupabase } from './supabase.js';
import { getFollowedChannels, getUsersById } from './twitch.js';

export async function syncFollowedChannels(user, accessToken) {
  const followed = await getFollowedChannels(accessToken, String(user.twitch_id));
  const profileById = new Map();

  if (followed.length > 0) {
    const profiles = await getUsersById(accessToken, followed.map((item) => item.broadcaster_id));
    for (const profile of profiles) profileById.set(String(profile.id), profile);
  }

  const syncedAt = new Date().toISOString();
  const rows = followed.map((item) => {
    const profile = profileById.get(String(item.broadcaster_id));
    return {
      user_id: user.id,
      twitch_channel_id: String(item.broadcaster_id),
      twitch_login: item.broadcaster_login,
      display_name: item.broadcaster_name || profile?.display_name || item.broadcaster_login,
      profile_image_url: profile?.profile_image_url || null,
      updated_at: syncedAt,
    };
  });

  const supabase = getSupabase();
  for (let i = 0; i < rows.length; i += 200) {
    const { error } = await supabase
      .from('followed_channels')
      .upsert(rows.slice(i, i + 200), { onConflict: 'user_id,twitch_channel_id' });
    if (error) throw error;
  }

  // Only prune after the full paginated Twitch read and all upserts succeeded.
  const followedIds = new Set(rows.map((row) => row.twitch_channel_id));
  const { data: existing, error: readError } = await supabase
    .from('followed_channels')
    .select('twitch_channel_id')
    .eq('user_id', user.id);
  if (readError) throw readError;

  const staleIds = (existing || [])
    .map((row) => row.twitch_channel_id)
    .filter((id) => !followedIds.has(id));
  if (staleIds.length > 0) {
    const { error } = await supabase
      .from('followed_channels')
      .delete()
      .eq('user_id', user.id)
      .in('twitch_channel_id', staleIds);
    if (error) throw error;
  }

  const { error: userError } = await supabase
    .from('users')
    .update({ last_followed_sync_at: syncedAt })
    .eq('id', user.id);
  if (userError) throw userError;

  return { followedCount: rows.length, syncedAt };
}
