// Live monitoring: poll Twitch for every monitored user, detect
// offline→live transitions, and send Web Push notifications.
//
// State lives entirely in Supabase (followed_channels.is_live / stream_id),
// so the worker recovers cleanly after restarts with no in-memory state loss.
// Deduplication: a notification is only sent when the stored stream_id
// differs from the current stream_id, plus a unique DB index on
// notification_history(user_id, stream_id) as a second guard.
import { config } from './config.js';
import { getSupabase, updateHeartbeat } from './db.js';
import { ensureValidToken, getFollowedChannels, getStreams, getUsersById } from './twitch.js';
import { buildLivePayload, sendPush } from './push.js';
import { decryptFcmToken, sendFcmLiveAlert } from './fcm.js';
import { logger } from './logger.js';

let pollCount = 0;

/** Run followed-channel sync for one user (add new follows, drop unfollows). */
async function syncFollowedChannels(supabase, user, accessToken) {
  const followed = await getFollowedChannels(accessToken, user.twitch_id);
  const profileById = new Map();
  if (followed.length > 0) {
    const profiles = await getUsersById(accessToken, followed.map((f) => f.broadcaster_id));
    for (const p of profiles) profileById.set(String(p.id), p);
  }
  const now = new Date().toISOString();
  const rows = followed.map((f) => {
    const profile = profileById.get(String(f.broadcaster_id));
    return {
      user_id: user.id,
      twitch_channel_id: String(f.broadcaster_id),
      twitch_login: f.broadcaster_login,
      display_name: f.broadcaster_name || profile?.display_name || f.broadcaster_login,
      profile_image_url: profile?.profile_image_url || null,
      updated_at: now,
    };
  });
  for (let i = 0; i < rows.length; i += 200) {
    const { error } = await supabase
      .from('followed_channels')
      .upsert(rows.slice(i, i + 200), { onConflict: 'user_id,twitch_channel_id' });
    if (error) throw error;
  }
  const followedIds = new Set(rows.map((r) => r.twitch_channel_id));
  const { data: existing } = await supabase
    .from('followed_channels')
    .select('twitch_channel_id')
    .eq('user_id', user.id);
  const stale = (existing || []).map((r) => r.twitch_channel_id).filter((id) => !followedIds.has(id));
  if (stale.length > 0) {
    await supabase.from('followed_channels').delete().eq('user_id', user.id).in('twitch_channel_id', stale);
  }
  await supabase.from('users').update({ last_followed_sync_at: now }).eq('id', user.id);
  logger.debug(`Synced ${followed.length} followed channels for ${user.twitch_login}`);
}

/** Send push notifications for one newly-live channel to all of the user's devices. */
async function notifyLive(supabase, user, channelRow, stream) {
  const [{ data: subs }, { data: fcmDevices, error: fcmError }] = await Promise.all([
    supabase
      .from('push_subscriptions')
      .select('*')
      .eq('user_id', user.id)
      .eq('is_active', true),
    supabase
      .from('fcm_devices')
      .select('*')
      .eq('user_id', user.id)
      .eq('is_active', true),
  ]);
  // The fcm_devices table may not exist until migration 002 is applied;
  // web push keeps working during that rollout window.
  const androidDevices = fcmError ? [] : (fcmDevices || []);

  if ((!subs || subs.length === 0) && androidDevices.length === 0) {
    logger.debug(`No active notification devices for ${user.twitch_login}; skipping notification for ${channelRow.twitch_login}`);
    return;
  }

  const payload = buildLivePayload({
    displayName: channelRow.display_name,
    login: channelRow.twitch_login,
    gameName: stream.game_name,
    profileImageUrl: channelRow.profile_image_url,
    thumbnailUrl: stream.thumbnail_url ? stream.thumbnail_url.replace('{width}x{height}', '440x248') : null,
    streamId: stream.id,
  });

  for (const sub of subs) {
    const result = await sendPush(sub, payload);
    if (result.ok) {
      await supabase.from('push_subscriptions').update({ last_success_at: new Date().toISOString(), last_error: null }).eq('id', sub.id);
      // History row — the unique index on (user_id, stream_id) dedupes retries.
      const { error } = await supabase.from('notification_history').insert({
        user_id: user.id,
        followed_channel_id: channelRow.id,
        twitch_channel_id: channelRow.twitch_channel_id,
        stream_id: stream.id,
        title: payload.title,
        body: payload.body,
        url: payload.data.url,
        push_subscription_id: sub.id,
        status: 'sent',
      });
      if (error && error.code !== '23505') {
        logger.warn(`History insert failed for ${channelRow.twitch_login}: ${error.message}`);
      }
    } else {
      logger.warn(`Push failed for ${user.twitch_login} → ${channelRow.twitch_login}: ${result.error}`);
      await supabase.from('push_subscriptions').update({
        last_error_at: new Date().toISOString(),
        last_error: result.error,
        is_active: result.expired ? false : sub.is_active,
      }).eq('id', sub.id);
      await supabase.from('notification_history').insert({
        user_id: user.id,
        followed_channel_id: channelRow.id,
        twitch_channel_id: channelRow.twitch_channel_id,
        stream_id: stream.id,
        title: payload.title,
        body: payload.body,
        url: payload.data.url,
        push_subscription_id: sub.id,
        status: result.expired ? 'expired' : 'failed',
        error: result.error,
      }).then(({ error }) => {
        if (error && error.code !== '23505') logger.warn(`History insert failed: ${error.message}`);
      });
    }
  }
  // Native Android devices (FCM) — same payload, rendered by the app's
  // TwitchFirebaseMessagingService. Failed/expired tokens are bookkept on
  // the fcm_devices row; expired tokens are deactivated and cleared.
  for (const device of androidDevices) {
    const token = decryptFcmToken(device.token_ciphertext);
    const result = token
      ? await sendFcmLiveAlert(token, payload)
      : { ok: false, expired: true, errorCode: 'token_unavailable' };
    if (result.ok) {
      await supabase.from('fcm_devices').update({ last_success_at: new Date().toISOString(), last_error: null }).eq('id', device.id);
      const { error } = await supabase.from('notification_history').insert({
        user_id: user.id,
        followed_channel_id: channelRow.id,
        twitch_channel_id: channelRow.twitch_channel_id,
        stream_id: stream.id,
        title: payload.title,
        body: payload.body,
        url: payload.data.url,
        push_subscription_id: null,
        status: 'sent',
      });
      if (error && error.code !== '23505') {
        logger.warn(`History insert failed for ${channelRow.twitch_login}: ${error.message}`);
      }
    } else {
      logger.warn(`FCM push failed for ${user.twitch_login} → ${channelRow.twitch_login}: ${result.errorCode}`);
      await supabase.from('fcm_devices').update({
        last_error_at: new Date().toISOString(),
        last_error: result.errorCode,
        is_active: result.expired ? false : device.is_active,
        ...(result.expired ? { token_hash: null, token_ciphertext: null } : {}),
      }).eq('id', device.id);
    }
  }

  const totalDevices = (subs || []).length + androidDevices.length;
  logger.info(`Notified ${user.twitch_login} about ${channelRow.twitch_login} going live (${totalDevices} device(s))`);
}

/** Process one user's followed channels against the current live streams. */
async function processUser(supabase, user, accessToken, stats) {
  const { data: channels, error } = await supabase
    .from('followed_channels')
    .select('*')
    .eq('user_id', user.id);
  if (error) throw error;
  if (!channels || channels.length === 0) return;

  stats.channelsChecked += channels.length;

  const streams = await getStreams(accessToken, channels.map((c) => c.twitch_channel_id));
  const streamByChannelId = new Map(streams.map((s) => [String(s.user_id), s]));
  stats.liveCount += streams.length;

  const now = new Date().toISOString();

  for (const channel of channels) {
    const stream = streamByChannelId.get(String(channel.twitch_channel_id));

    if (stream) {
      const isNewStream = !channel.is_live || channel.stream_id !== String(stream.id);
      const patch = {
        is_live: true,
        stream_id: String(stream.id),
        stream_title: stream.title || null,
        game_name: stream.game_name || null,
        game_id: stream.game_id || null,
        thumbnail_url: stream.thumbnail_url || null,
        viewer_count: stream.viewer_count ?? null,
        started_at: stream.started_at || null,
        last_seen_live_at: now,
        last_checked_at: now,
      };
      if (isNewStream) patch.last_seen_live_at = now;
      const { error: updErr } = await supabase.from('followed_channels').update(patch).eq('id', channel.id);
      if (updErr) throw updErr;

      // Notify only on a genuine offline→live transition (or a new stream id),
      // only when both the global and per-channel switches are on.
      if (isNewStream && user.notifications_enabled && channel.notifications_enabled) {
        await notifyLive(supabase, user, channel, stream);
      }
    } else if (channel.is_live) {
      // Stream ended.
      const { error: updErr } = await supabase
        .from('followed_channels')
        .update({
          is_live: false,
          stream_id: null,
          stream_title: null,
          game_name: null,
          game_id: null,
          thumbnail_url: null,
          viewer_count: null,
          started_at: null,
          last_checked_at: now,
        })
        .eq('id', channel.id);
      if (updErr) throw updErr;
      logger.debug(`${channel.twitch_login} went offline (for ${user.twitch_login})`);
    } else {
      await supabase.from('followed_channels').update({ last_checked_at: now }).eq('id', channel.id);
    }
  }

  await supabase.from('users').update({ last_twitch_check_at: now }).eq('id', user.id);
}

/** Simple concurrency limiter so we stay well under Twitch rate limits. */
async function runWithConcurrency(items, limit, fn) {
  const queue = [...items];
  const workers = Array.from({ length: Math.min(limit, queue.length) }, async () => {
    while (queue.length > 0) {
      const item = queue.shift();
      await fn(item);
    }
  });
  await Promise.all(workers);
}

/** One full monitoring pass. Never throws — errors are logged and heartbeated. */
export async function pollOnce() {
  pollCount += 1;
  const startedAt = Date.now();
  const pollStartedIso = new Date().toISOString();
  const supabase = getSupabase();
  const stats = { channelsChecked: 0, liveCount: 0 };
  let lastError = null;

  try {
    // Only monitor users who can actually receive notifications:
    // global switch on, not flagged for re-auth, and at least one active device.
    const { data: users, error } = await supabase
      .from('users')
      .select('*')
      .eq('notifications_enabled', true)
      .eq('needs_reauth', false);
    if (error) throw error;

    // Keep the follow cache current even before a browser has enabled push.
    // Live polling/push fan-out still requires at least one active device
    // (web push subscription and/or native Android FCM registration).
    const [{ data: subscriptions, error: subscriptionError }, { data: fcmRows, error: fcmListError }] = await Promise.all([
      supabase.from('push_subscriptions').select('user_id').eq('is_active', true),
      supabase.from('fcm_devices').select('user_id').eq('is_active', true),
    ]);
    if (subscriptionError) throw subscriptionError;
    const usersWithPush = new Set((subscriptions || []).map((row) => row.user_id));
    for (const row of fcmListError ? [] : (fcmRows || [])) usersWithPush.add(row.user_id);
    const eligibleUsers = users || [];
    const syncIntervalMs = config.pollIntervalMs * config.followedSyncEveryPolls;

    logger.debug(`Poll #${pollCount}: follow-sync for ${eligibleUsers.length} user(s); live-monitoring ${usersWithPush.size} user(s)`);

    await runWithConcurrency(eligibleUsers, config.maxConcurrency, async (user) => {
      try {
        const accessToken = await ensureValidToken(user);
        if (!accessToken) {
          logger.debug(`Skipping ${user.twitch_login}: token unavailable (needs re-auth)`);
          return;
        }
        const lastSync = user.last_followed_sync_at ? new Date(user.last_followed_sync_at).getTime() : 0;
        if (!lastSync || Date.now() - lastSync >= syncIntervalMs) {
          await syncFollowedChannels(supabase, user, accessToken);
        }
        if (usersWithPush.has(user.id)) {
          await processUser(supabase, user, accessToken, stats);
        }
      } catch (err) {
        lastError = `${user.twitch_login}: ${err.message}`;
        if (err.code === 'TWITCH_RATE_LIMITED') {
          const waitMs = Math.max(1000, (err.retryAfter || 1) * 1000);
          logger.warn(`Rate limited while processing ${user.twitch_login}; backing off ${waitMs}ms`);
          await new Promise((r) => setTimeout(r, waitMs));
        } else if (err.code === 'TWITCH_UNAUTHORIZED') {
          logger.warn(`${user.twitch_login}: Twitch token rejected; will refresh next poll`);
        } else {
          logger.error(`Error processing ${user.twitch_login}:`, err.message);
        }
      }
    });

    const durationMs = Date.now() - startedAt;
    logger.info(`Poll #${pollCount} done in ${durationMs}ms — ${stats.channelsChecked} channel(s) checked, ${stats.liveCount} live`);
  } catch (err) {
    lastError = err.message;
    logger.error('Poll failed:', err.message);
  }

  try {
    await updateHeartbeat({
      lastPollAt: pollStartedIso,
      lastSuccessAt: lastError ? undefined : new Date().toISOString(),
      lastError,
      channelsChecked: stats.channelsChecked,
      liveCount: stats.liveCount,
    });
  } catch (err) {
    logger.warn('Heartbeat update failed:', err.message);
  }
}
