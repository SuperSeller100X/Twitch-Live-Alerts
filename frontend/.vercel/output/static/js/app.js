/* Twitch Live Alerts — dashboard client (vanilla JS, no build step). */
'use strict';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

let currentUser = null;
let channels = [];
let pushSupported = false;
let currentSubscription = null;

function toast(message, isError = false) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.toggle('toast-error', isError);
  el.hidden = false;
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => { el.hidden = true; }, 4200);
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

function formatTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  const diff = Date.now() - d.getTime();
  if (diff < 60_000) return 'just now';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} min ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} h ago`;
  return d.toLocaleString();
}

function formatViewers(n) {
  if (n == null) return '';
  if (n >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k viewers`;
  return `${n} viewers`;
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/* ---------------- Auth / topbar ---------------- */

function renderTopbar() {
  const wrap = $('#topbarActions');
  if (!currentUser) {
    wrap.innerHTML = '<a class="btn btn-primary btn-sm" href="/api/auth/twitch/login">Log in with Twitch</a>';
    return;
  }
  const avatar = currentUser.profile_image_url
    ? `<img src="${escapeHtml(currentUser.profile_image_url)}" alt="" />` : '';
  wrap.innerHTML = `
    <span class="user-chip">${avatar}<span class="user-name">${escapeHtml(currentUser.display_name || currentUser.twitch_login)}</span></span>
    <button class="btn btn-sm" id="logoutBtn" type="button">Log out</button>`;
  $('#logoutBtn').addEventListener('click', async () => {
    const installationId = window.AndroidTLA?.installationId?.();
    await api('/api/auth/logout', {
      method: 'POST',
      body: JSON.stringify(installationId ? { installation_id: installationId } : {}),
    }).catch(() => {});
    window.AndroidTLA?.onLoggedOut?.();
    location.href = '/';
  });
}

async function loadMe() {
  try {
    const data = await api('/api/auth/me');
    sessionStorage.removeItem('tla_post_oauth_check');
    currentUser = data.user;
    renderTopbar();
    window.AndroidTLA?.sessionReady?.(String(data.user.id));
    $('#hero').hidden = true;
    $('#dashboard').hidden = false;
    $('#reauthBanner').hidden = !currentUser.needs_reauth;
    $('#statFollowed').textContent = data.stats.total_followed;
    $('#statLive').textContent = data.stats.live_now;
    $('#statPush').textContent = (data.stats.push_subscriptions || 0) + (data.stats.fcm_devices || 0);
    $('#statLastCheck').textContent = formatTime(currentUser.last_twitch_check_at);
    $('#globalToggle').checked = !!currentUser.notifications_enabled;
    $('#syncInfo').textContent = currentUser.last_followed_sync_at
      ? `Last synced ${formatTime(currentUser.last_followed_sync_at)}.` : 'Not synced yet — use “Refresh from Twitch”.';
    await Promise.all([loadChannels(), loadStatus(), refreshPushState()]);
  } catch (err) {
    if (err.status === 401) {
      const returnedFromOAuth = sessionStorage.getItem('tla_post_oauth_check') === '1';
      sessionStorage.removeItem('tla_post_oauth_check');
      currentUser = null;
      renderTopbar();
      $('#hero').hidden = false;
      $('#dashboard').hidden = true;
      if (returnedFromOAuth) {
        toast('Twitch returned, but this browser did not retain the sign-in session. Use the canonical site URL and allow cookies, then try again.', true);
      }
    } else {
      toast(err.message, true);
    }
  }
}

/* ---------------- Channels ---------------- */

async function loadChannels() {
  const list = $('#channelsList');
  list.innerHTML = '<div class="skeleton">Loading channels…</div>';
  try {
    const data = await api('/api/channels');
    channels = data.channels || [];
    renderChannels();
    renderLive();
  } catch (err) {
    list.innerHTML = `<div class="empty">Could not load channels. ${escapeHtml(err.message)}</div>`;
  }
}

function renderChannels() {
  const list = $('#channelsList');
  if (channels.length === 0) {
    list.innerHTML = '<div class="empty">No followed channels yet. Click “Refresh from Twitch” to import them.</div>';
    return;
  }
  list.innerHTML = channels.map((c) => `
    <div class="channel-row" data-id="${c.id}">
      ${c.profile_image_url ? `<img class="channel-avatar" src="${escapeHtml(c.profile_image_url)}" alt="" loading="lazy" />` : '<span class="channel-avatar"></span>'}
      <span class="live-dot ${c.is_live ? '' : 'off'}" aria-hidden="true"></span>
      <div class="channel-meta">
        <div class="channel-name">${escapeHtml(c.display_name || c.twitch_login)}</div>
        <div class="channel-sub">
          <span class="channel-status ${c.is_live ? 'live' : 'offline'}">${c.is_live ? 'LIVE' : 'OFFLINE'}</span>
          ${c.is_live ? `<span class="channel-game">${escapeHtml(c.game_name || c.stream_title || 'Streaming')}</span>` : ''}
          ${c.is_live && c.viewer_count != null ? `<span class="channel-viewers">${escapeHtml(formatViewers(c.viewer_count))}</span>` : ''}
        </div>
      </div>
      <a class="channel-link" href="https://www.twitch.tv/${encodeURIComponent(c.twitch_login)}" target="_blank" rel="noopener">View</a>
      <label class="switch" title="Notifications for this channel">
        <input type="checkbox" class="channel-toggle" data-id="${c.id}" ${c.notifications_enabled ? 'checked' : ''} />
        <span class="switch-track"></span>
      </label>
    </div>`).join('');

  $$('.channel-toggle').forEach((input) => {
    input.addEventListener('change', async () => {
      const enabled = input.checked;
      input.disabled = true;
      try {
        await api('/api/channels/toggle', {
          method: 'POST',
          body: JSON.stringify({ channel_id: input.dataset.id, notifications_enabled: enabled }),
        });
        const ch = channels.find((x) => x.id === input.dataset.id);
        if (ch) ch.notifications_enabled = enabled;
        toast(enabled ? 'Notifications enabled for this channel.' : 'Notifications muted for this channel.');
      } catch (err) {
        input.checked = !enabled;
        toast(err.message, true);
      } finally {
        input.disabled = false;
      }
    });
  });
}

function renderLive() {
  const wrap = $('#liveList');
  const live = channels.filter((c) => c.is_live);
  if (live.length === 0) {
    wrap.innerHTML = '<div class="empty">Nobody you follow is live right now.</div>';
    return;
  }
  wrap.innerHTML = live.map((c) => {
    const thumb = c.thumbnail_url ? c.thumbnail_url.replace('{width}x{height}', '440x248') : '';
    return `
    <a class="live-card" href="https://www.twitch.tv/${encodeURIComponent(c.twitch_login)}" target="_blank" rel="noopener">
      <div class="live-thumb">
        ${thumb ? `<img src="${escapeHtml(thumb)}" alt="" loading="lazy" />` : ''}
        <span class="live-badge">LIVE</span>
        ${c.viewer_count != null ? `<span class="viewers-badge">${escapeHtml(formatViewers(c.viewer_count))}</span>` : ''}
      </div>
      <div class="live-body">
        ${c.profile_image_url ? `<img src="${escapeHtml(c.profile_image_url)}" alt="" loading="lazy" />` : ''}
        <div>
          <p class="live-channel">${escapeHtml(c.display_name || c.twitch_login)}</p>
          <p class="live-title">${escapeHtml(c.stream_title || '')}</p>
          <p class="live-game">${escapeHtml(c.game_name || '')}</p>
        </div>
      </div>
    </a>`;
  }).join('');
}

/* ---------------- Status / recent ---------------- */

async function loadStatus() {
  try {
    const data = await api('/api/status');
    if (data.worker?.last_success_at) {
      $('#statLastCheck').textContent = formatTime(data.worker.last_success_at);
    }
    const list = $('#recentList');
    const recent = data.recent_notifications || [];
    if (recent.length === 0) {
      list.innerHTML = '<div class="empty">No notifications sent yet.</div>';
      return;
    }
    list.innerHTML = recent.map((n) => `
      <div class="recent-row">
        <div>
          <div class="recent-title">${escapeHtml(n.title)}</div>
          <div class="recent-body">${escapeHtml(n.body)}</div>
        </div>
        <span class="recent-time">${escapeHtml(formatTime(n.sent_at))}</span>
      </div>`).join('');
  } catch {
    /* non-fatal */
  }
}

/* ---------------- Push ---------------- */

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i);
  return output;
}

async function refreshPushState() {
  const btn = $('#pushEnableBtn');
  const text = $('#pushStatusText');

  // The native Android shell uses FCM instead of Web Push. Remove only a
  // subscription owned by this WebView to avoid two alerts on the same phone;
  // ordinary browser/PWA subscriptions are untouched.
  if (window.AndroidTLA?.isNative?.()) {
    pushSupported = false;
    btn.hidden = true;
    btn.disabled = true;
    $('#iosHint').hidden = true;
    $('#installHint').hidden = true;
    text.textContent = 'Native Android notifications are managed by the app toolbar.';
    try {
      const reg = await navigator.serviceWorker.ready;
      currentSubscription = await reg.pushManager.getSubscription();
      if (currentSubscription) {
        await api('/api/push/unsubscribe', {
          method: 'POST', body: JSON.stringify({ endpoint: currentSubscription.endpoint }),
        });
        await currentSubscription.unsubscribe();
        currentSubscription = null;
      }
    } catch { /* best effort; FCM remains the native transport */ }
    return;
  }

  pushSupported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  btn.hidden = false;
  btn.disabled = false;

  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent || '');
  const isStandalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  $('#iosHint').hidden = !(isIOS && !isStandalone);
  $('#installHint').hidden = isStandalone;

  if (!pushSupported) {
    text.textContent = 'Push is not supported in this browser.';
    btn.disabled = true;
    btn.textContent = 'Not supported';
    return;
  }

  try {
    const reg = await navigator.serviceWorker.ready;
    currentSubscription = await reg.pushManager.getSubscription();
    if (currentSubscription) {
      text.textContent = `Enabled on this device (${Notification.permission}).`;
      btn.textContent = 'Disable';
    } else if (Notification.permission === 'denied') {
      text.textContent = 'Notifications are blocked. Re-enable them in your browser settings.';
      btn.textContent = 'Blocked';
      btn.disabled = true;
    } else {
      text.textContent = 'Not enabled on this device yet.';
      btn.textContent = 'Enable';
    }
  } catch (err) {
    text.textContent = 'Could not check push status.';
  }
}

async function enablePush() {
  const btn = $('#pushEnableBtn');
  btn.disabled = true;
  try {
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      toast('Notification permission was not granted.', true);
      return;
    }
    const { publicKey } = await api('/api/push/vapid-public-key');
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    });
    await api('/api/push/subscribe', { method: 'POST', body: JSON.stringify(sub.toJSON()) });
    currentSubscription = sub;
    toast('Notifications enabled on this device.');
    await refreshPushState();
    await loadMeStatsOnly();
  } catch (err) {
    toast(`Could not enable notifications: ${err.message}`, true);
  } finally {
    btn.disabled = false;
  }
}

async function disablePush() {
  const btn = $('#pushEnableBtn');
  btn.disabled = true;
  try {
    if (currentSubscription) {
      await api('/api/push/unsubscribe', {
        method: 'POST',
        body: JSON.stringify({ endpoint: currentSubscription.endpoint }),
      }).catch(() => {});
      await currentSubscription.unsubscribe().catch(() => {});
      currentSubscription = null;
    }
    toast('Notifications disabled on this device.');
    await refreshPushState();
    await loadMeStatsOnly();
  } finally {
    btn.disabled = false;
  }
}

async function loadMeStatsOnly() {
  try {
    const data = await api('/api/auth/me');
    $('#statPush').textContent = (data.stats.push_subscriptions || 0) + (data.stats.fcm_devices || 0);
  } catch { /* ignore */ }
}

/* ---------------- Wire up ---------------- */

function init() {
  const params = new URLSearchParams(location.search);
  if (params.get('logged_in')) {
    sessionStorage.setItem('tla_post_oauth_check', '1');
    toast('Checking your Twitch sign-in…');
  }
  const authError = params.get('auth_error');
  if (authError === 'missing_follow_scope') {
    toast('Twitch did not grant permission to read your followed channels. Log in again and approve the requested access.', true);
  } else if (authError) {
    toast(`Twitch sign-in failed (${authError}). Please try again.`, true);
  }
  if (params.get('follow_sync') === 'failed') {
    toast('You are signed in, but Twitch follows could not be synced. Use “Refresh from Twitch” to retry.', true);
  }
  if (authError || params.get('logged_in') || params.get('follow_sync')) {
    history.replaceState(null, '', location.pathname);
  }

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  $('#globalToggle').addEventListener('change', async (e) => {
    const enabled = e.target.checked;
    e.target.disabled = true;
    try {
      await api('/api/preferences', { method: 'POST', body: JSON.stringify({ notifications_enabled: enabled }) });
      if (currentUser) currentUser.notifications_enabled = enabled;
      toast(enabled ? 'All notifications enabled.' : 'All notifications paused.');
    } catch (err) {
      e.target.checked = !enabled;
      toast(err.message, true);
    } finally {
      e.target.disabled = false;
    }
  });

  $('#pushEnableBtn').addEventListener('click', () => {
    if (currentSubscription) disablePush(); else enablePush();
  });

  $('#pushTestBtn').addEventListener('click', async (e) => {
    e.target.disabled = true;
    try {
      const data = await api('/api/push/test', { method: 'POST' });
      toast(data.sent > 0 ? 'Test notification sent.' : 'No device received the test. Check push setup.');
    } catch (err) {
      toast(err.message, true);
    } finally {
      e.target.disabled = false;
    }
  });

  $('#refreshChannelsBtn').addEventListener('click', async (e) => {
    const btn = e.target;
    btn.disabled = true;
    btn.textContent = 'Syncing…';
    try {
      const data = await api('/api/channels/refresh', { method: 'POST' });
      toast(`Synced ${data.followed_count} followed channels.`);
      await loadMe();
    } catch (err) {
      toast(err.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Refresh from Twitch';
    }
  });

  // Auto-refresh dashboard data every 30s while the tab is open.
  setInterval(() => {
    if (currentUser && !document.hidden) {
      loadChannels().catch(() => {});
      loadStatus().catch(() => {});
    }
  }, 30_000);

  loadMe();
}

document.addEventListener('DOMContentLoaded', init);
