# Twitch Live Alerts — Frontend (Vercel)

Website (installable PWA), Twitch OAuth login, dashboard, and serverless API routes. The API uses a single catch-all Vercel Function at `api/[...path].js` to route all 14 existing `/api/*` URLs to their real handlers under `handlers/`. This keeps Hobby deployments below the 12-function limit without removing endpoints or features.

## Build and verify the function budget

```bash
npm ci
npm run build
```

The build check fails if there is more than one function file under `api/` or if the router no longer contains all 14 handler imports.

## Deploy

Use the existing `twitch-live-alerts` Vercel project (do not create another project), with this folder as the project root. The configured build command is `npm run build`, the install command is `npm install`, and the output directory is `public`. Set the environment variables from `.env.example` in the existing project. Full instructions: see `../README.md` Step 4.

## Local development

```bash
cp .env.example .env.local   # fill in values
npm install
npx vercel dev               # http://localhost:3000
```

Add `http://localhost:3000/api/auth/twitch/callback` as a redirect URL in your Twitch app for local OAuth.
