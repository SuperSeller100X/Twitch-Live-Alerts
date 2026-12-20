// GET /api/health — public health check (used by Vercel / uptime monitors).
import { json } from '../lib/auth.js';
import { fcmCredentialState, fcmServerConfigured } from '../lib/fcm.js';

export default async function handler(req, res) {
  if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed' });
  return json(res, 200, {
    ok: true,
    service: 'twitch-live-alerts-frontend',
    time: new Date().toISOString(),
    fcm_credential: fcmCredentialState(),
    fcm_configured: fcmServerConfigured(),
  });
}
