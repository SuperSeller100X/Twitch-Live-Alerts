// GET /api/push/vapid-public-key — public VAPID key for the browser.
// The public key is safe to expose; the private key never leaves the server.
import { getSessionUser, json } from '../../lib/auth.js';

export default async function handler(req, res) {
  if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed' });
  const user = await getSessionUser(req);
  if (!user) return json(res, 401, { error: 'Not logged in' });
  const publicKey = process.env.VAPID_PUBLIC_KEY;
  if (!publicKey) return json(res, 500, { error: 'Push notifications are not configured on the server.' });
  return json(res, 200, { publicKey });
}
