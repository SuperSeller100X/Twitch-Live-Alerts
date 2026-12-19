// POST /api/auth/logout — destroys the session and clears the cookie.
import { clearSessionCookie, destroySession, json } from '../../lib/auth.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });
  await destroySession(req);
  res.setHeader('Set-Cookie', clearSessionCookie());
  return json(res, 200, { ok: true });
}
