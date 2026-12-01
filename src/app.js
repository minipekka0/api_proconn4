/**
 * Creates the whole stats API and connects its layers:
 *
 *   routes/      HTTP → validation → service call → JSON answer
 *   services/    business logic (ELO, ranks, anti-farming, statistics, leaderboard)
 *   webhooks/    subscriptions, signed delivery queue with retries
 *   middleware/  API key, rate limit, validation, error format
 *   storage/     JSON file persistence
 *
 * Nothing starts until start() is called, so tests can run several instances on random ports.
 */
import http from 'node:http';
import express from 'express';

import { Database } from './storage/database.js';
import { JsonFileStore } from './storage/jsonFileStore.js';
import { MatchService } from './services/matchService.js';
import { PlayerService } from './services/playerService.js';
import { WebhookDispatcher } from './webhooks/dispatcher.js';
import { SubscriptionService } from './webhooks/subscriptionService.js';
import { requireApiKey } from './middleware/apiKey.js';
import { rateLimitPerApiKey } from './middleware/rateLimit.js';
import { notFoundHandler, createErrorHandler } from './middleware/errorHandler.js';
import { createHealthRouter } from './routes/healthRoutes.js';
import { createPlayerRouter } from './routes/playerRoutes.js';
import { createMatchRouter } from './routes/matchRoutes.js';
import { createLeaderboardRouter } from './routes/leaderboardRoutes.js';
import { createSubscriptionRouter } from './routes/subscriptionRoutes.js';
import { createDeliveryRouter } from './routes/deliveryRoutes.js';

/**
 * @param {object} config from loadConfig()
 * @param {object} [options]
 * @param {object} [options.store]      storage (default: JSON file config.dataFile); tests pass a MemoryStore
 * @param {Function} [options.fetchImpl] HTTP client for webhooks (tests can fake it)
 * @param {Function} [options.now]       clock (tests)
 */
export function createStatsApi(config, { logger = console, store, fetchImpl = fetch, now = Date.now } = {}) {
  // ----- layers ----------------------------------------------------------------
  const database = new Database(store ?? new JsonFileStore(config.dataFile, { logger }));
  const dispatcher = new WebhookDispatcher({
    database,
    secret: config.webhooks.secret,
    timeoutMs: config.webhooks.timeoutMs,
    retryDelaysMs: config.webhooks.retryDelaysMs,
    pollIntervalMs: config.webhooks.pollIntervalMs,
    historyLimit: config.webhooks.historyLimit,
    fetchImpl,
    now,
    logger,
  });
  const matchService = new MatchService({
    database,
    eventPublisher: dispatcher,
    eloSettings: config.elo,
    antiFarmingSettings: config.antiFarming,
    now,
    logger,
  });
  const playerService = new PlayerService({ database });
  const subscriptionService = new SubscriptionService({
    database,
    dispatcher,
    secret: config.webhooks.secret,
    verificationTimeoutMs: config.webhooks.verificationTimeoutMs,
    fetchImpl,
    now,
    logger,
  });
  const startedAtMs = now();

  // ----- HTTP ------------------------------------------------------------------
  const app = express();
  app.disable('x-powered-by');

  app.use(createHealthRouter({ database, dispatcher, startedAtMs, now })); // no API key
  app.use(requireApiKey(config.apiKeys));
  app.use(rateLimitPerApiKey({ ...config.rateLimit, now }));
  app.use(express.json({ limit: '32kb' }));

  app.use(createPlayerRouter({ playerService }));
  app.use(createMatchRouter({ matchService, database, dispatcher, now }));
  app.use(createLeaderboardRouter({ playerService }));
  app.use(createSubscriptionRouter({ subscriptionService }));
  app.use(createDeliveryRouter({ dispatcher, database }));

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));

  const httpServer = http.createServer(app);

  // ----- start / stop ----------------------------------------------------------
  async function start(port = config.port) {
    await database.load();
    await listen(httpServer, port);
    dispatcher.start(); // also continues deliveries that were waiting before a restart
    const address = httpServer.address();
    logger.info(`Stats API running: http://localhost:${address.port}  (players ${database.players.size}, matches ${database.matches.size}, `
      + `subscriptions ${database.subscriptions.size}, waiting webhooks ${dispatcher.countByStatus().PENDING + dispatcher.countByStatus().RETRYING})`);
    return { port: address.port };
  }

  async function stop() {
    await dispatcher.stop();
    await new Promise((resolve) => httpServer.close(resolve));
    await database.save();
  }

  return { app, httpServer, database, dispatcher, start, stop };
}

/** Starts listening; a busy port gives a clear message instead of a stack trace. */
function listen(server, port) {
  return new Promise((resolve, reject) => {
    server.once('error', (error) => {
      reject(error.code === 'EADDRINUSE'
        ? new Error(`Port ${port} is already in use. Stop the other program or set a different PORT in .env.`)
        : error);
    });
    server.listen(port, resolve);
  });
}
