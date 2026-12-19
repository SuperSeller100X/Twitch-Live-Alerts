// Server-side ESP32-triggered monitoring pass.
// This deliberately keeps Supabase/Twitch/Web Push credentials in Vercel.
// The Wispbyte worker remains an independent, unchanged implementation.
import { createHash } from 'node:crypto';
import { getSupabase } from './supabase.js';
import { ensureValidToken, getStreams } from './twitch.js';
import { syncFollowedChannels } from './follow-sync.js';
import { buildLivePayload, sendPush } from './push.js';
import { decryptFcmToken, sendFcmNotification } from './fcm.js';

const FOLLOW_SYNC_INTERVAL_MS = 10 * 60 * 1000; // worker default: 30 x 20-second polls
const MAX_USER_CONCURRENCY = 3;

async function runWithConcurrency(items, limit, fn) {
  const queue = [...items];
  const jobs = Array.from({ length: Math.min(limit, queue.length) }, async () => {
    while (queue.length) await fn(queue.shift());
  });
  await Promise.all(jobs);
}

async function notifyLive(supabase, user, channel, stream) {
  const [{ data: subscriptions, error: webError }, { data: fcmDevices, error: fcmError }] = await Promise.all([
    supabase.from('push_subscriptions').select('*').eq('user_id', user.id).eq('is_active', true),
    supabase.from('fcm_devices').select('*').eq('user_id', user.id).eq('is_active', true),
  ]);
  if (webError) throw webError;
  // Rollout is additive: if the FCM migration is not yet applied, keep the
  // existing Web Push path running and do not fail an otherwise valid poll.
  if (fcmError) console.error('[esp32-worker] FCM device lookup unavailable; Web Push remains active.');
  const androidDevices = fcmError ? [] : (fcmDevices || []);
  if (!subscriptions?.length && androidDevices.length === 0) return;

  const payload = buildLivePayload({
    displayName: channel.display_name,
    login: channel.twitch_login,
    gameName: stream.game_name,
    profileImageUrl: channel.profile_image_url,
    thumbnailUrl: stream.thumbnail_url?.replace('{width}x{height}', '440x248') || null,
    streamId: stream.id,
  });
  const sentAt = new Date().toISOString();

  for (const subscription of subscriptions || []) {
    const result = await sendPush(subscription, payload);
    if (result.ok) {
      const { error: updateError } = await supabase.from('push_subscriptions')
        .update({ last_success_at: sentAt, last_error: null }).eq('id', subscription.id);
      if (updateError) throw updateError;
      const { error: historyError } = await supabase.from('notification_history').insert({
        user_id: user.id,
        followed_channel_id: channel.id,
        twitch_channel_id: channel.twitch_channel_id,
        stream_id: String(stream.id),
        title: payload.title,
        body: payload.body,
        url: payload.data.url,
        push_subscription_id: subscription.id,
        status: 'sent',
      });
      // Keep the existing unique (user_id, stream_id) event history rule.
      if (historyError && historyError.code !== '23505') throw historyError;
    } else {
      const { error: updateError } = await supabase.from('push_subscriptions').update({
        last_error_at: sentAt,
        last_error: result.error,
        is_active: result.expired ? false : subscription.is_active,
      }).eq('id', subscription.id);
      if (updateError) throw updateError;
      const { error: historyError } = await supabase.from('notification_history').insert({
        user_id: user.id,
        followed_channel_id: channel.id,
        twitch_channel_id: channel.twitch_channel_id,
        stream_id: String(stream.id),
        title: payload.title,
        body: payload.body,
        url: payload.data.url,
        push_subscription_id: subscription.id,
        status: result.expired ? 'expired' : 'failed',
        error: result.error,
      });
      if (historyError && historyError.code !== '23505') throw historyError;
    }
  }

  for (const device of androidDevices) {
    let result;
    try {
      const token = decryptFcmToken(device.token_ciphertext);
      result = token
        ? await sendFcmNotification(token, payload)
        : { ok: false, expired: true, errorCode: 'token_unavailable' };
    } catch {
      result = { ok: false, expired: true, errorCode: 'token_unavailable' };
    }

    if (result.ok) {
      const { error: updateError } = await supabase.from('fcm_devices').update({
        last_success_at: sentAt,
        last_error: null,
      }).eq('id', device.id);
      if (updateError) throw updateError;
      const { error: historyError } = await supabase.from('notification_history').insert({
        user_id: user.id,
        followed_channel_id: channel.id,
        twitch_channel_id: channel.twitch_channel_id,
        stream_id: String(stream.id),
        title: payload.title,
        body: payload.body,
        url: payload.data.url,
        push_subscription_id: null,
        status: 'sent',
      });
      // History records a live event once per user/stream even when it reaches
      // multiple transports/devices; a duplicate key is expected and harmless.
      if (historyError && historyError.code !== '23505') throw historyError;
    } else {
      const { error: updateError } = await supabase.from('fcm_devices').update({
        last_error_at: sentAt,
        last_error: result.errorCode,
        is_active: result.expired ? false : device.is_active,
        token_hash: result.expired ? null : device.token_hash,
        token_ciphertext: result.expired ? null : device.token_ciphertext,
      }).eq('id', device.id);
      if (updateError) throw updateError;
      const { error: historyError } = await supabase.from('notification_history').insert({
        user_id: user.id,
        followed_channel_id: channel.id,
        twitch_channel_id: channel.twitch_channel_id,
        stream_id: String(stream.id),
        title: payload.title,
        body: payload.body,
        url: payload.data.url,
        push_subscription_id: null,
        status: result.expired ? 'expired' : 'failed',
        error: result.errorCode,
      });
      if (historyError && historyError.code !== '23505') throw historyError;
    }
  }
}
async function processUser(supabase, user, accessToken, stats) {
  const { data: channels, error } = await supabase.from('followed_channels')
    .select('*').eq('user_id', user.id);
  if (error) throw error;
  if (!channels?.length) return;

  stats.channelsChecked += channels.length;
  const streams = await getStreams(accessToken, channels.map((channel) => channel.twitch_channel_id));
  const streamByChannel = new Map(streams.map((stream) => [String(stream.user_id), stream]));
  stats.liveCount += streams.length;
  const now = new Date().toISOString();

  for (const channel of channels) {
    const stream = streamByChannel.get(String(channel.twitch_channel_id));
    if (stream) {
      const isNewStream = !channel.is_live || channel.stream_id !== String(stream.id);
      const { error: updateError } = await supabase.from('followed_channels').update({
        is_live: true,
        stream_id: String(stream.id),
        stream_title: stream.title || null,
        game_name: stream.game_name || null,
        game_id: stream.game_id || null,
        thumbnail_url: stream.thumbnail_url || null,
        viewer_count: stream.viewer_count ?? null,
        started_at: stream.started_at || null,
        // Preserve the current worker's behavior: refresh this timestamp on each live check.
        last_seen_live_at: now,
        last_checked_at: now,
      }).eq('id', channel.id);
      if (updateError) throw updateError;
      if (isNewStream && user.notifications_enabled && channel.notifications_enabled) {
        await notifyLive(supabase, user, channel, stream);
      }
    } else if (channel.is_live) {
      const { error: updateError } = await supabase.from('followed_channels').update({
        is_live: false,
        stream_id: null,
        stream_title: null,
        game_name: null,
        game_id: null,
        thumbnail_url: null,
        viewer_count: null,
        started_at: null,
        last_checked_at: now,
      }).eq('id', channel.id);
      if (updateError) throw updateError;
    } else {
      const { error: updateError } = await supabase.from('followed_channels')
        .update({ last_checked_at: now }).eq('id', channel.id);
      if (updateError) throw updateError;
    }
  }

  const { error: userUpdateError } = await supabase.from('users')
    .update({ last_twitch_check_at: now }).eq('id', user.id);
  if (userUpdateError) throw userUpdateError;
}

/** Run the same Twitch-to-Supabase-to-push path on the trusted Vercel backend. */
export async function runEsp32Poll() {
  const supabase = getSupabase();
  const pollStartedAt = new Date().toISOString();
  const stats = { channelsChecked: 0, liveCount: 0 };
  const failures = [];

  const { data: users, error: usersError } = await supabase.from('users')
    .select('*').eq('notifications_enabled', true).eq('needs_reauth', false);
  if (usersError) throw usersError;
  const [{ data: activeSubscriptions, error: subscriptionsError }, { data: activeFcmDevices, error: fcmDevicesError }] = await Promise.all([
    supabase.from('push_subscriptions').select('user_id').eq('is_active', true),
    supabase.from('fcm_devices').select('user_id').eq('is_active', true),
  ]);
  if (subscriptionsError) throw subscriptionsError;
  // The FCM table is an additive migration. Before rollout, Web Push users still
  // follow the exact previous path; after rollout, FCM-only users are included.
  if (fcmDevicesError) console.error('[esp32-worker] FCM device list unavailable; Web Push users remain active.');
  const usersWithPush = new Set([
    ...(activeSubscriptions || []).map((row) => row.user_id),
    ...(fcmDevicesError ? [] : (activeFcmDevices || []).map((row) => row.user_id)),
  ]);

  await runWithConcurrency(users || [], MAX_USER_CONCURRENCY, async (user) => {
    try {
      const token = await ensureValidToken(user);
      if (!token) return;
      const lastSync = user.last_followed_sync_at ? Date.parse(user.last_followed_sync_at) : 0;
      if (!lastSync || Date.now() - lastSync >= FOLLOW_SYNC_INTERVAL_MS) {
        await syncFollowedChannels(user, token);
      }
      if (usersWithPush.has(user.id)) await processUser(supabase, user, token, stats);
    } catch (error) {
      // Do not include upstream message/body or credentials in API responses/logs.
      failures.push({ userIdHash: createHash('sha256').update(String(user.id)).digest('hex').slice(0, 10) });
      console.error('[esp32-worker] One account failed during poll; details withheld.');
    }
  });

  const finishedAt = new Date().toISOString();
  const heartbeatPatch = {
    last_poll_at: pollStartedAt,
    channels_checked: stats.channelsChecked,
    live_count: stats.liveCount,
    last_error: failures.length ? `${failures.length} account(s) failed` : null,
    updated_at: finishedAt,
  };
  if (!failures.length) heartbeatPatch.last_success_at = finishedAt;
  const { error: heartbeatError } = await supabase.from('worker_heartbeat')
    .update(heartbeatPatch).eq('id', 1);
  if (heartbeatError) throw heartbeatError;

  return {
    ok: failures.length === 0,
    channelsChecked: stats.channelsChecked,
    liveCount: stats.liveCount,
    heartbeatUpdated: true,
    failedAccounts: failures.length,
    polledAt: pollStartedAt,
  };
}
