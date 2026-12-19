// POST /api/worker/poll — private ESP32-triggered poll.
// Disabled by default so deploying the route cannot compete with the live
// Wispbyte worker. Enable only after intentionally switching worker ownership.
import { createHash, timingSafeEqual } from 'node:crypto';
import { json } from '../../lib/auth.js';
import { runEsp32Poll } from '../../lib/esp32-poll.js';

function authorized(req) {
  const expected = process.env.ESP32_WORKER_TOKEN;
  if (!expected) return false;
  const header = req.headers?.authorization || req.headers?.Authorization || '';
  const match = /^Bearer ([^\s]+)$/.exec(header);
  if (!match) return false;

  // Fixed-size timing-safe comparison; raw credentials are never logged.
  const presentedDigest = createHash('sha256').update(match[1], 'utf8').digest();
  const expectedDigest = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(presentedDigest, expectedDigest);
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return json(res, 405, { ok: false, error: 'method_not_allowed' });
  }
  if (!authorized(req)) return json(res, 401, { ok: false, error: 'unauthorized' });
  if (process.env.ESP32_WORKER_ENABLED !== 'true') {
    return json(res, 503, { ok: false, error: 'worker_disabled' });
  }

  try {
    const result = await runEsp32Poll();
    if (!result.ok || !result.heartbeatUpdated) {
      return json(res, 502, {
        ok: false,
        channels_checked: result.channelsChecked,
        live_count: result.liveCount,
        heartbeat_updated: result.heartbeatUpdated,
        error: 'poll_incomplete',
      });
    }
    return json(res, 200, {
      ok: true,
      channels_checked: result.channelsChecked,
      live_count: result.liveCount,
      heartbeat_updated: true,
      polled_at: result.polledAt,
    });
  } catch {
    console.error('[api/worker/poll] Poll failed; details withheld.');
    return json(res, 502, { ok: false, error: 'poll_failed', heartbeat_updated: false });
  }
}
