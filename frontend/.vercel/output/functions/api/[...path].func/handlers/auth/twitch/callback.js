// GET /api/auth/twitch/callback?code=...&state=...
// Validate Twitch grants, persist the user/tokens/session, and perform the
// initial follows sync before returning the user to the same callback origin.
import crypto from 'node:crypto';
import { getSupabase } from '../../../lib/supabase.js';
import { exchangeCodeForTokens, getCurrentUser, storeTokens, validateToken } from '../../../lib/twitch.js';
import { createSession } from '../../../lib/auth.js';
import { syncFollowedChannels } from '../../../lib/follow-sync.js';

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    try { out[key] = decodeURIComponent(part.slice(idx + 1).trim()); }
    catch { out[key] = part.slice(idx + 1).trim(); }
  }
  return out;
}

function clearOAuthStateCookie() {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `tla_oauth_state=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
}

function redirectHome(res, query, cookies = []) {
  res.statusCode = 302;
  res.setHeader('Cache-Control', 'no-store, private');
  res.setHeader('Location', `/?${query}`);
  if (cookies.length) res.setHeader('Set-Cookie', cookies);
  res.end();
}

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.statusCode = 405;
    res.setHeader('Cache-Control', 'no-store');
    return res.end('Method not allowed');
  }
  const url = new URL(req.url, 'http://localhost');
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const oauthError = url.searchParams.get('error');

  if (oauthError) return redirectHome(res, `auth_error=${encodeURIComponent(oauthError)}`);
  if (!code || !state) return redirectHome(res, 'auth_error=missing_code');

  // SameSite=Lax permits the top-level GET back from Twitch; compare state in
  // constant time after validating equal byte length.
  const cookies = parseCookies(req);
  const expected = cookies.tla_oauth_state || '';
  const expectedBytes = Buffer.from(expected);
  const actualBytes = Buffer.from(state);
  if (!expected || expectedBytes.length !== actualBytes.length || !crypto.timingSafeEqual(expectedBytes, actualBytes)) {
    return redirectHome(res, 'auth_error=invalid_state', [clearOAuthStateCookie()]);
  }

  try {
    const tokens = await exchangeCodeForTokens(code);
    const validation = await validateToken(tokens.access_token);
    if (!validation) return redirectHome(res, 'auth_error=invalid_twitch_token', [clearOAuthStateCookie()]);
    if (validation.client_id !== process.env.TWITCH_CLIENT_ID) {
      return redirectHome(res, 'auth_error=wrong_twitch_app', [clearOAuthStateCookie()]);
    }
    const rawScopes = validation.scopes ?? tokens.scope ?? [];
    const grantedScopes = new Set(Array.isArray(rawScopes) ? rawScopes : String(rawScopes).split(/\s+/).filter(Boolean));
    if (!grantedScopes.has('user:read:follows')) {
      return redirectHome(res, 'auth_error=missing_follow_scope', [clearOAuthStateCookie()]);
    }

    const twitchUser = await getCurrentUser(tokens.access_token);
    if (!twitchUser || String(validation.user_id) !== String(twitchUser.id)) {
      return redirectHome(res, 'auth_error=twitch_user_mismatch', [clearOAuthStateCookie()]);
    }

    const supabase = getSupabase();
    const { data: user, error: upsertError } = await supabase
      .from('users')
      .upsert(
        {
          twitch_id: String(twitchUser.id),
          twitch_login: twitchUser.login,
          display_name: twitchUser.display_name,
          profile_image_url: twitchUser.profile_image_url,
          email: twitchUser.email || null,
          needs_reauth: false,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'twitch_id' }
      )
      .select('id, twitch_id')
      .single();
    if (upsertError) throw upsertError;

    // Tokens are encrypted before persistence; the browser only receives the
    // random session cookie, never either Twitch token.
    await storeTokens(user.id, tokens);
    const sessionCookie = await createSession(user.id, req.headers['user-agent']);

    // A successful sign-in should populate follows immediately instead of
    // waiting for a dashboard button or a worker polling interval. Sync failure
    // does not destroy the valid login; show a visible retry hint instead.
    let followSyncFailed = false;
    try {
      const result = await syncFollowedChannels(user, tokens.access_token);
      console.info('[auth/callback] Twitch session and initial follows sync completed', {
        follows: result.followedCount,
      });
    } catch (err) {
      followSyncFailed = true;
      console.error('[auth/callback] initial follows sync failed', {
        code: err.code || null,
        status: err.status || null,
      });
    }

    const query = followSyncFailed ? 'logged_in=1&follow_sync=failed' : 'logged_in=1';
    return redirectHome(res, query, [clearOAuthStateCookie(), sessionCookie]);
  } catch (err) {
    console.error('[auth/callback] Twitch sign-in failed', {
      code: err.code || null,
      status: err.status || null,
      message: err.message,
    });
    return redirectHome(res, 'auth_error=login_failed', [clearOAuthStateCookie()]);
  }
}
