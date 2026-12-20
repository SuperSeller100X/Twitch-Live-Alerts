import dotenv from 'dotenv';
dotenv.config();

function num(name, fallback) {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

export const config = {
  twitchClientId: process.env.TWITCH_CLIENT_ID || '',
  twitchClientSecret: process.env.TWITCH_CLIENT_SECRET || '',
  supabaseUrl: process.env.SUPABASE_URL || '',
  supabaseServiceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY || '',
  encryptionKey: process.env.ENCRYPTION_KEY || '',
  vapidPublicKey: process.env.VAPID_PUBLIC_KEY || '',
  vapidPrivateKey: process.env.VAPID_PRIVATE_KEY || '',
  vapidSubject: process.env.VAPID_SUBJECT || '',
  firebaseServiceAccountJson: process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '',
  pollIntervalMs: num('POLL_INTERVAL_MS', 20_000),
  followedSyncEveryPolls: num('FOLLOWED_SYNC_EVERY_POLLS', 30),
  maxConcurrency: num('MAX_CONCURRENCY', 3),
  logLevel: (process.env.LOG_LEVEL || 'info').toLowerCase(),
};

export function validateConfig() {
  const missing = [];
  if (!config.twitchClientId) missing.push('TWITCH_CLIENT_ID');
  if (!config.twitchClientSecret) missing.push('TWITCH_CLIENT_SECRET');
  if (!config.supabaseUrl) missing.push('SUPABASE_URL');
  if (!config.supabaseServiceRoleKey) missing.push('SUPABASE_SERVICE_ROLE_KEY');
  if (!config.encryptionKey) missing.push('ENCRYPTION_KEY');
  if (!config.vapidPublicKey) missing.push('VAPID_PUBLIC_KEY');
  if (!config.vapidPrivateKey) missing.push('VAPID_PRIVATE_KEY');
  if (!config.vapidSubject) missing.push('VAPID_SUBJECT');
  if (missing.length > 0) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  }
  if (config.pollIntervalMs < 10_000) {
    console.warn(`[config] POLL_INTERVAL_MS=${config.pollIntervalMs} is very aggressive; Twitch rate limits may be hit. 20000 is recommended.`);
  }
}
