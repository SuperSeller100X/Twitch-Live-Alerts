import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROUTES } from '../api/[...path].js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const apiRoot = path.join(root, 'api');
const apiFiles = fs.readdirSync(apiRoot, { withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
  .map((entry) => entry.name);
const nested = [];
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.name.endsWith('.js')) nested.push(path.relative(apiRoot, full));
  }
}
for (const entry of fs.readdirSync(apiRoot, { withFileTypes: true })) {
  if (entry.isDirectory()) walk(path.join(apiRoot, entry.name));
}

if (!apiFiles.includes('[...path].js') || apiFiles.length !== 1 || nested.length !== 0) {
  console.error(`Expected exactly one Vercel API function (api/[...path].js); found: ${[...apiFiles, ...nested].join(', ') || '(none)'}`);
  process.exit(1);
}

const vercelConfig = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8'));
const apiRewrite = vercelConfig.rewrites?.find((rule) => rule.source === '/api/:path*');
if (!apiRewrite || apiRewrite.destination !== '/api/[...path]?path=$1') {
  console.error('Missing the required /api/:path* rewrite to the shared catch-all function.');
  process.exit(1);
}

const expectedRoutes = [
  'auth/me', 'auth/logout', 'auth/twitch/login', 'auth/twitch/callback',
  'channels', 'channels/refresh', 'channels/toggle', 'health', 'preferences',
  'push/subscribe', 'push/test', 'push/unsubscribe', 'push/vapid-public-key', 'status', 'worker/poll',
  'fcm/register', 'fcm/unregister',
];
const registeredRoutes = Object.keys(ROUTES).sort();
if (registeredRoutes.length !== expectedRoutes.length || expectedRoutes.some((route) => !ROUTES[route])) {
  console.error(`Expected all ${expectedRoutes.length} API endpoints in the router; found ${registeredRoutes.length}: ${registeredRoutes.join(', ')}`);
  process.exit(1);
}
console.log(`Deployment check passed: ${apiFiles.length} Serverless Function, ${registeredRoutes.length} API endpoints.`);
