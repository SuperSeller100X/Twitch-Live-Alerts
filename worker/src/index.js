// Twitch Live Alerts — monitoring worker entry point.
// Run continuously on a VPS (see ecosystem.config.js / PM2).
// All state is in Supabase, so restarts are safe: the first poll after a
// restart simply re-reads live status from Twitch and the DB.
import { config, validateConfig } from './config.js';
import { pollOnce } from './monitor.js';
import { logger } from './logger.js';

let timer = null;
let polling = false;
let shuttingDown = false;

async function tick() {
  if (polling || shuttingDown) return; // never overlap polls
  polling = true;
  try {
    await pollOnce();
  } catch (err) {
    logger.error('Unhandled poll error:', err?.message || err);
  } finally {
    polling = false;
  }
}

function schedule() {
  timer = setInterval(tick, config.pollIntervalMs);
}

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`Received ${signal} — shutting down gracefully…`);
  if (timer) clearInterval(timer);
  // Wait for an in-flight poll to finish (bounded).
  const deadline = Date.now() + 15_000;
  while (polling && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 250));
  }
  logger.info('Shutdown complete.');
  process.exit(0);
}

async function main() {
  try {
    validateConfig();
  } catch (err) {
    logger.error(err.message);
    process.exit(1);
  }

  logger.info(`Starting Twitch Live Alerts worker (poll every ${config.pollIntervalMs}ms)`);
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('unhandledRejection', (err) => logger.error('unhandledRejection:', err?.message || err));
  process.on('uncaughtException', (err) => logger.error('uncaughtException:', err?.message || err));

  await tick(); // first poll immediately, then on interval
  schedule();
}

main();
