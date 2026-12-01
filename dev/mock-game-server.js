/**
 * DEVELOPMENT MOCK of the Connect Four game server — NOT part of our API, only a stand-in for the
 * partner while developing. It behaves like their server (connect-four/server/http/statsWebhookRoute.js):
 *
 *   - POST /webhooks/stats: checks the HMAC signature and the timestamp (max 300 s), deduplicates by eventId,
 *     answers 200 accepted / duplicate / ignored, 400 for a broken event, 401 for a bad signature,
 *   - registers itself as a subscriber (POST /subscriptions),
 *   - sends a series of POST /matches: normal games, a DUPLICATE and an INVALID match, then prints the webhooks.
 *
 *   npm run mock:game                 run the scenario against http://localhost:4000 and exit
 *   npm run mock:game -- --keep       keep receiving webhooks until Ctrl+C
 *
 * Settings (environment / .env): STATS_API_URL (default http://localhost:4000), API key = first of API_KEYS,
 * WEBHOOK_SECRET, MOCK_GAME_PORT (default 3000).
 */
import http from 'node:http';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { verifySignature, SIGNATURE_HEADER, TIMESTAMP_HEADER } from '../src/webhooks/signature.js';

const KNOWN_EVENT_TYPES = ['player.rank_changed', 'leaderboard.new_leader'];

/** The receiving side only. Used by the CLI below and by the integration tests. */
export function createMockGameServer({ secret, logger = console }) {
  const receivedEvents = [];
  const processedEventIds = new Set();
  let answerOverride = null; // tests: force e.g. 503 to simulate an outage

  const app = express();
  app.post('/webhooks/stats', express.raw({ type: () => true }), (request, response) => {
    if (answerOverride) {
      return response.status(answerOverride).json({ error: 'MOCK_OUTAGE', message: `Forced HTTP ${answerOverride}.` });
    }
    const rawBody = Buffer.isBuffer(request.body) ? request.body.toString('utf8') : '';
    const check = verifySignature({
      secret, rawBody, signatureHeader: request.get(SIGNATURE_HEADER), timestampHeader: request.get(TIMESTAMP_HEADER),
    });
    if (!check.ok) {
      logger.warn(`[mock game] rejected webhook: ${check.reason}`);
      return response.status(401).json({ error: 'INVALID_SIGNATURE', message: check.reason });
    }
    let event;
    try {
      event = JSON.parse(rawBody);
    } catch {
      return response.status(400).json({ error: 'INVALID_JSON', message: 'Body must be JSON.' });
    }
    if (typeof event?.eventId !== 'string' || typeof event.type !== 'string' || typeof event.data !== 'object' || event.data === null) {
      return response.status(400).json({ error: 'INVALID_EVENT', message: 'eventId, type and data are required.' });
    }
    if (processedEventIds.has(event.eventId)) {
      return response.json({ status: 'duplicate', eventId: event.eventId });
    }
    processedEventIds.add(event.eventId);
    receivedEvents.push(event);
    const status = KNOWN_EVENT_TYPES.includes(event.type) ? 'accepted' : 'ignored';
    logger.info(`[mock game] webhook ${event.type} ${JSON.stringify(event.data)} → ${status}`);
    return response.json({ status, eventId: event.eventId });
  });

  const httpServer = http.createServer(app);
  return {
    receivedEvents,
    setAnswerOverride: (httpStatus) => { answerOverride = httpStatus; },
    start: (port) => new Promise((resolve, reject) => {
      httpServer.once('error', reject);
      httpServer.listen(port, () => resolve(httpServer.address().port));
    }),
    stop: () => new Promise((resolve) => httpServer.close(resolve)),
  };
}

// ---------------------------------------------------------------------------
// CLI: npm run mock:game
// ---------------------------------------------------------------------------

async function callApi(baseUrl, apiKey, method, path, body) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'X-API-Key': apiKey, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(2500), // the same timeout as the real game server
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function runScenario() {
  await import('dotenv/config');
  const baseUrl = (process.env.STATS_API_URL ?? 'http://localhost:4000').replace(/\/+$/, '');
  const apiKey = process.env.STATS_API_KEY ?? (process.env.API_KEYS ?? 'dev-api-key').split(',')[0].trim();
  const secret = process.env.WEBHOOK_SECRET ?? 'dev-webhook-secret';
  const port = Number(process.env.MOCK_GAME_PORT ?? 3000);
  const keepRunning = process.argv.includes('--keep');

  const mockGame = createMockGameServer({ secret });
  await mockGame.start(port);
  const webhookUrl = `http://localhost:${port}/webhooks/stats`;
  console.log(`Mock game server: ${webhookUrl}   →   stats API ${baseUrl}\n`);

  const print = (label, answer) => console.log(`${label.padEnd(44)} HTTP ${answer.status}  ${JSON.stringify(answer.body)}`);
  const run = crypto.randomBytes(2).toString('hex'); // new players every run, so ranks really change
  const [alice, bob, carol] = [`alice_${run}`, `bob_${run}`, `carol_${run}`];
  const endedAt = (minutesAgo) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
  const match = (matchId, playerA, playerB, result, minutesAgo, endReason = result === 'DRAW' ? 'BOARD_FULL' : 'FOUR_IN_A_ROW') => ({
    matchId: `m_${run}_${matchId}`, playerA, playerB, result, endReason, moveCount: result === 'DRAW' ? 42 : 17,
    startedAt: endedAt(minutesAgo + 3), endedAt: endedAt(minutesAgo),
  });

  try {
    print('POST /subscriptions', await callApi(baseUrl, apiKey, 'POST', '/subscriptions', { url: webhookUrl, events: KNOWN_EVENT_TYPES }));
    print('POST /subscriptions (same URL again)', await callApi(baseUrl, apiKey, 'POST', '/subscriptions', { url: webhookUrl }));
    print(`GET /players/${alice}/rating (unknown)`, await callApi(baseUrl, apiKey, 'GET', `/players/${alice}/rating`));

    const firstMatch = match('1', alice, bob, 'A_WIN', 30);
    print('POST /matches alice beats bob', await callApi(baseUrl, apiKey, 'POST', '/matches', firstMatch));
    print('POST /matches the SAME matchId again', await callApi(baseUrl, apiKey, 'POST', '/matches', firstMatch));
    print('POST /matches alice beats carol', await callApi(baseUrl, apiKey, 'POST', '/matches', match('2', alice, carol, 'A_WIN', 20)));
    print('POST /matches bob vs carol draw', await callApi(baseUrl, apiKey, 'POST', '/matches', match('3', bob, carol, 'DRAW', 10)));
    print('POST /matches INVALID (same players, bad result)', await callApi(baseUrl, apiKey, 'POST', '/matches',
      { matchId: `m_${run}_bad`, playerA: alice, playerB: alice, result: 'WHO_KNOWS', endedAt: endedAt(1) }));
    print(`GET /players/${alice}/rating`, await callApi(baseUrl, apiKey, 'GET', `/players/${alice}/rating`));
    print('GET /leaderboard?limit=3', await callApi(baseUrl, apiKey, 'GET', '/leaderboard?limit=3'));
  } catch (error) {
    console.error(`\nThe stats API does not answer (${error.cause?.code ?? error.message}). Is it running on ${baseUrl}?`);
    await mockGame.stop();
    process.exit(1);
  }

  await new Promise((resolve) => setTimeout(resolve, 2000)); // webhooks are sent after the answers
  console.log(`\nReceived webhooks: ${mockGame.receivedEvents.length}`);
  mockGame.receivedEvents.forEach((event) => console.log(`  ${event.type.padEnd(24)} ${JSON.stringify(event.data)}`));

  if (keepRunning) {
    console.log('\nStill receiving webhooks (Ctrl+C to stop)...');
  } else {
    await mockGame.stop();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await runScenario();
}
