// GET /api/auth/twitch/login — starts the Twitch OAuth flow.
// Redirects the browser to Twitch's authorize endpoint.
import crypto from 'node:crypto';
import { TWITCH_SCOPES, redirectUri } from '../../../lib/twitch.js';

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.statusCode = 405;
    return res.end('Method not allowed');
  }
  const clientId = process.env.TWITCH_CLIENT_ID;
  if (!clientId) {
    res.statusCode = 500;
    return res.end('Server misconfigured: TWITCH_CLIENT_ID missing');
  }

  // OAuth redirects and state cookies must never be cached or shared.
  res.setHeader('Cache-Control', 'no-store, private');
  // CSRF protection: random state stored in a short-lived httpOnly cookie.
  const state = crypto.randomBytes(24).toString('base64url');
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `tla_oauth_state=${encodeURIComponent(state)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600${secure}`);

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri(),
    response_type: 'code',
    scope: TWITCH_SCOPES,
    state,
    force_verify: 'false',
  });
  res.statusCode = 302;
  res.setHeader('Location', `https://id.twitch.tv/oauth2/authorize?${params.toString()}`);
  res.end();
}
