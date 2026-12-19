// Twitch Helix API helpers (server-side only).
// Docs: https://dev.twitch.tv/docs/api-reference/
import { decrypt, encrypt } from './crypto.js';
import { getSupabase } from './supabase.js';

const TWITCH_TOKEN_URL = 'https://id.twitch.tv/oauth2/token';
const TWITCH_VALIDATE_URL = 'https://id.twitch.tv/oauth2/validate';
const HELIX_BASE = 'https://api.twitch.tv/helix';

export const TWITCH_SCOPES = ['user:read:follows', 'user:read:email'].join(' ');

function clientId() {
  const id = process.env.TWITCH_CLIENT_ID;
  if (!id) throw new Error('TWITCH_CLIENT_ID is not set.');
  return id;
}
function clientSecret() {
  const s = process.env.TWITCH_CLIENT_SECRET;
  if (!s) throw new Error('TWITCH_CLIENT_SECRET is not set.');
  return s;
}
export function redirectUri() {
  const uri = process.env.TWITCH_REDIRECT_URI;
  if (!uri) throw new Error('TWITCH_REDIRECT_URI is not set.');
  return uri;
}

async function helixGet(path, accessToken) {
  const res = await fetch(`${HELIX_BASE}${path}`, {
    headers: {
      'Client-Id': clientId(),
      Authorization: `Bearer ${accessToken}`,
    },
  });
  if (res.status === 401) {
    const err = new Error('Twitch token rejected (401).');
    err.code = 'TWITCH_UNAUTHORIZED';
    err.status = 401;
    throw err;
  }
  if (res.status === 429) {
    const err = new Error('Twitch rate limit hit (429).');
    err.code = 'TWITCH_RATE_LIMITED';
    err.status = 429;
    err.retryAfter = Number(res.headers.get('retry-after') || 0);
    throw err;
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    const err = new Error(`Twitch API error ${res.status}: ${text.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

/** Exchange an authorization code for tokens. */
export async function exchangeCodeForTokens(code) {
  const body = new URLSearchParams({
    client_id: clientId(),
    client_secret: clientSecret(),
    code,
    grant_type: 'authorization_code',
    redirect_uri: redirectUri(),
  });
  const res = await fetch(TWITCH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`Twitch token exchange failed (${res.status}): ${data.message || JSON.stringify(data).slice(0, 300)}`);
  }
  return data; // { access_token, refresh_token, expires_in, scope, token_type }
}

/** Refresh an access token. Throws with code INVALID_GRANT when the refresh token is dead. */
export async function refreshTokens(refreshToken) {
  const body = new URLSearchParams({
    client_id: clientId(),
    client_secret: clientSecret(),
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  });
  const res = await fetch(TWITCH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(`Twitch token refresh failed (${res.status}): ${data.message || 'unknown error'}`);
    err.status = res.status;
    if (res.status === 400 && /invalid grant/i.test(data.message || '')) err.code = 'INVALID_GRANT';
    throw err;
  }
  return data;
}

/** Validate a token. Returns the validate payload or null if invalid. */
export async function validateToken(accessToken) {
  const res = await fetch(TWITCH_VALIDATE_URL, {
    headers: { Authorization: `OAuth ${accessToken}` },
  });
  if (!res.ok) return null;
  return res.json().catch(() => null);
}

/** GET /helix/users — the currently authenticated user. */
export async function getCurrentUser(accessToken) {
  const data = await helixGet('/users', accessToken);
  return data.data?.[0] || null;
}

/** GET /helix/users?id=... — batched profile lookup (max 100 ids). */
export async function getUsersById(accessToken, ids) {
  const unique = [...new Set(ids.filter(Boolean))];
  const out = [];
  for (let i = 0; i < unique.length; i += 100) {
    const chunk = unique.slice(i, i + 100);
    const qs = chunk.map((id) => `id=${encodeURIComponent(id)}`).join('&');
    const data = await helixGet(`/users?${qs}`, accessToken);
    out.push(...(data.data || []));
  }
  return out;
}

/**
 * GET /helix/channels/followed — ALL followed channels (paginated).
 * Returns [{ broadcaster_id, broadcaster_login, broadcaster_name }]
 */
export async function getFollowedChannels(accessToken, userId) {
  const results = [];
  let cursor = null;
  do {
    const qs = new URLSearchParams({ user_id: userId, first: '100' });
    if (cursor) qs.set('after', cursor);
    const data = await helixGet(`/channels/followed?${qs.toString()}`, accessToken);
    results.push(...(data.data || []));
    cursor = data.pagination?.cursor || null;
  } while (cursor);
  return results;
}

/**
 * GET /helix/streams?user_id=... — live streams for the given channel ids.
 * Accepts up to 100 ids per request; batches automatically.
 * Returns an array of stream objects (only live channels are returned).
 */
export async function getStreams(accessToken, userIds) {
  const unique = [...new Set(userIds.filter(Boolean))];
  if (unique.length === 0) return [];
  const out = [];
  for (let i = 0; i < unique.length; i += 100) {
    const chunk = unique.slice(i, i + 100);
    const qs = chunk.map((id) => `user_id=${encodeURIComponent(id)}`).join('&');
    const data = await helixGet(`/streams?${qs}`, accessToken);
    out.push(...(data.data || []));
  }
  return out;
}

/**
 * Ensure the user's access token is valid, refreshing it when needed.
 * Persists the new tokens (encrypted) back to the DB.
 * Returns a valid access token, or null when the user must re-authenticate.
 *
 * `userRow` must include: id, access_token_encrypted, refresh_token_encrypted,
 * token_expires_at, needs_reauth.
 */
export async function ensureValidToken(userRow) {
  if (userRow.needs_reauth) return null;

  const expiresAt = userRow.token_expires_at ? new Date(userRow.token_expires_at).getTime() : 0;
  const needsRefresh = !userRow.access_token_encrypted || expiresAt - Date.now() < 60_000;

  if (!needsRefresh) {
    try {
      return decrypt(userRow.access_token_encrypted);
    } catch {
      // Fall through to refresh.
    }
  }

  if (!userRow.refresh_token_encrypted) {
    await markNeedsReauth(userRow.id);
    return null;
  }

  let refreshToken;
  try {
    refreshToken = decrypt(userRow.refresh_token_encrypted);
  } catch {
    await markNeedsReauth(userRow.id);
    return null;
  }

  try {
    const tokens = await refreshTokens(refreshToken);
    const supabase = getSupabase();
    const newExpiry = new Date(Date.now() + Number(tokens.expires_in || 3600) * 1000).toISOString();
    const { error } = await supabase
      .from('users')
      .update({
        access_token_encrypted: encrypt(tokens.access_token),
        refresh_token_encrypted: encrypt(tokens.refresh_token || refreshToken),
        token_expires_at: newExpiry,
        needs_reauth: false,
      })
      .eq('id', userRow.id);
    if (error) throw error;
    return tokens.access_token;
  } catch (err) {
    if (err.code === 'INVALID_GRANT') {
      await markNeedsReauth(userRow.id);
      return null;
    }
    throw err;
  }
}

async function markNeedsReauth(userId) {
  try {
    await getSupabase().from('users').update({ needs_reauth: true }).eq('id', userId);
  } catch {
    /* best effort */
  }
}

/** Persist freshly obtained tokens for a user (encrypted). */
export async function storeTokens(userId, tokens) {
  const supabase = getSupabase();
  const expiry = new Date(Date.now() + Number(tokens.expires_in || 3600) * 1000).toISOString();
  const { error } = await supabase
    .from('users')
    .update({
      access_token_encrypted: encrypt(tokens.access_token),
      refresh_token_encrypted: encrypt(tokens.refresh_token),
      token_expires_at: expiry,
      needs_reauth: false,
    })
    .eq('id', userId);
  if (error) throw error;
}
