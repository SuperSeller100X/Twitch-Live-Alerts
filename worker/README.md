# Twitch Live Alerts — VPS worker

The worker uses the Twitch Helix API, Supabase, and Web Push. Its state is persisted in Supabase, so restarting the process does not depend on in-memory live-state. For your 512 MB RAM / 1 GB disk VPS, PM2 is configured for one process with a 220 MB restart ceiling; the worker runs with one-user concurrency to keep peak memory modest.

## Install on an existing Node.js 20+ Ubuntu/Debian VPS

First transfer `twitch-live-alerts.zip` from your computer to the VPS, for example with `scp`. Then run these commands in the VPS shell:

```bash
mkdir -p "$HOME/apps/twitch-live-alerts"
unzip -o "$HOME/twitch-live-alerts.zip" -d "$HOME/apps"
cd "$HOME/apps/twitch-live-alerts/worker"
npm ci --omit=dev
npm cache clean --force
mkdir -p logs
cp .env.example .env
nano .env
```

Fill `.env` with the following values. Keep this file private (`chmod 600 .env`). Use the **same** encryption and VAPID values configured in Vercel. Get the Supabase service/secret key from the Supabase dashboard; never paste it into browser code or commit it.

```dotenv
TWITCH_CLIENT_ID=your_twitch_client_id
TWITCH_CLIENT_SECRET=your_twitch_client_secret
SUPABASE_URL=https://clhaskpyaazptcwjjslq.supabase.co
SUPABASE_SERVICE_ROLE_KEY=your_supabase_secret_service_key
ENCRYPTION_KEY=the_same_base64_32_byte_key_as_vercel
VAPID_PUBLIC_KEY=the_same_vapid_public_key_as_vercel
VAPID_PRIVATE_KEY=the_same_vapid_private_key_as_vercel
VAPID_SUBJECT=mailto:your_contact_email
POLL_INTERVAL_MS=20000
FOLLOWED_SYNC_EVERY_POLLS=30
MAX_CONCURRENCY=1
LOG_LEVEL=info
```

The generated VAPID values and encryption key are in the local, git-ignored `.deployment-secrets/` directory created during setup; they are not included in the ZIP. The Vercel `VAPID_SUBJECT` is currently set to `mailto:putz.lmao@proton.me`; if you use a different subject on the VPS, update Vercel to match. Twitch Client ID and Secret must come from your Twitch developer application.

To push to **native Android devices** (the APK) as well as web push, also set `FIREBASE_SERVICE_ACCOUNT_JSON` — the same Firebase service account used by the frontend (Firebase console → Project settings → Service accounts → Generate new private key), pasted as one line. It is optional: without it the worker simply skips Android devices and keeps sending web push.

Start and enable PM2 on reboot:

```bash
chmod 600 .env
npm install -g pm2
pm2 start ecosystem.config.js
pm2 save
pm2 startup
```

PM2 prints one privileged `sudo ...` command after `pm2 startup`; copy and run that exact command, then run `pm2 save` again. Verify:

```bash
pm2 status
pm2 logs twitch-live-alerts-worker --lines 50
```

Expected startup log: `Starting Twitch Live Alerts worker`. A healthy poll writes `worker_heartbeat.last_success_at` in Supabase. It will not show a heartbeat until the worker has valid Twitch and Supabase credentials and makes its first successful pass.

## Upload from your computer (example)

Replace `VPS_HOST` and `VPS_USER` with your provider's SSH host and username. Run locally from the folder containing the ZIP:

```bash
scp twitch-live-alerts.zip VPS_USER@VPS_HOST:~/twitch-live-alerts.zip
ssh VPS_USER@VPS_HOST
```

## Operations

```bash
pm2 status
pm2 logs twitch-live-alerts-worker
pm2 restart twitch-live-alerts-worker
pm2 stop twitch-live-alerts-worker
pm2 save
```

The poll interval is 20 seconds by default, targeting notifications within 30 seconds in normal operating conditions; Twitch throttling, network outages, VPS suspension, or large workloads can extend that. Never run multiple worker instances against the same app. One instance, database state, and the deduplication index are intended to avoid duplicate alerts across restarts. Push delivery still requires a real browser subscription and must be tested on a device; it is not verified merely by starting the worker.
