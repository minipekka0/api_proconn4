/**
 * The whole API over real HTTP, with a real webhook receiver (dev/mock-game-server.js).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createStatsApi } from '../../src/app.js';
import { MemoryStore } from '../../src/storage/jsonFileStore.js';
import { createMockGameServer } from '../../dev/mock-game-server.js';
import { testConfig, silentLogger } from '../helpers.js';

const API_KEY = 'test-key';
let statsApi;
let baseUrl;
let mockGame;
let webhookUrl;

before(async () => {
  mockGame = createMockGameServer({ secret: 'test-secret', logger: silentLogger });
  webhookUrl = `http://localhost:${await mockGame.start(0)}/webhooks/stats`;
  statsApi = createStatsApi(testConfig(), { store: new MemoryStore(), logger: silentLogger });
  baseUrl = `http://localhost:${(await statsApi.start(0)).port}`;
});

after(async () => {
  await statsApi.stop();
  await mockGame.stop();
});

async function call(method, urlPath, { body, apiKey = API_KEY, rawBody, url = baseUrl } = {}) {
  const response = await fetch(`${url}${urlPath}`, {
    method,
    headers: { ...(apiKey && { 'X-API-Key': apiKey }), 'Content-Type': 'application/json' },
    body: rawBody ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  const text = await response.text();
  return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : null };
}

async function waitUntil(condition, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('Condition not met in time.');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const matchBody = (matchId, playerA, playerB, result = 'A_WIN') => ({
  matchId, playerA, playerB, result, endedAt: new Date(Date.now() - 1000).toISOString(),
  endReason: result === 'DRAW' ? 'BOARD_FULL' : 'FOUR_IN_A_ROW', moveCount: result === 'DRAW' ? 42 : 7,
});

test('health works without an API key; everything else needs one (401 INVALID_API_KEY)', async () => {
  const health = await call('GET', '/health', { apiKey: null });
  assert.equal(health.status, 200);
  assert.equal(health.body.status, 'ok');
  assert.equal(typeof health.body.pendingDeliveries, 'number');

  assert.deepEqual((await call('GET', '/leaderboard', { apiKey: null })).body.error, 'INVALID_API_KEY');
  const wrongKey = await call('GET', '/leaderboard', { apiKey: 'nope' });
  assert.equal(wrongKey.status, 401);
  assert.equal(typeof wrongKey.body.message, 'string');
});

test('subscription: verified with a test event, same URL → the existing one, unreachable URL → 400', async () => {
  const created = await call('POST', '/subscriptions', { body: { url: webhookUrl, events: ['player.rank_changed', 'leaderboard.new_leader'] } });
  assert.equal(created.status, 201);
  assert.match(created.body.subscriptionId, /^sub_/);
  assert.ok(mockGame.receivedEvents.some((event) => event.type === 'subscription.test'), 'the test event arrived');

  const again = await call('POST', '/subscriptions', { body: { url: webhookUrl } });
  assert.equal(again.status, 200);
  assert.equal(again.body.subscriptionId, created.body.subscriptionId);
  assert.equal((await call('GET', '/subscriptions')).body.total, 1);

  const unreachable = await call('POST', '/subscriptions', { body: { url: 'http://localhost:9/webhooks/stats' } });
  assert.equal(unreachable.status, 400);
  assert.equal(unreachable.body.error, 'WEBHOOK_URL_UNREACHABLE');
});

test('contract flow: unknown player 404, match 201 with ratings, duplicate 200, webhooks after the answer', async () => {
  assert.deepEqual((await call('GET', '/players/richard/rating')).body, { error: 'PLAYER_NOT_FOUND', message: 'Unknown player.' });

  const created = await call('POST', '/matches', { body: matchBody('m_8f3a12bc', 'richard', 'lukas') });
  assert.equal(created.status, 201);
  assert.deepEqual(created.body, { matchId: 'm_8f3a12bc', ratings: { richard: 1020, lukas: 980 }, ratingChanges: { richard: 20, lukas: -20 }, rated: true });

  const duplicate = await call('POST', '/matches', { body: matchBody('m_8f3a12bc', 'richard', 'lukas') });
  assert.equal(duplicate.status, 200);
  assert.deepEqual(duplicate.body, { ...created.body, duplicate: true });

  assert.deepEqual((await call('GET', '/players/richard/rating')).body, { playerId: 'richard', rating: 1020, rank: 'SILVER' });

  // lukas fell from SILVER to BRONZE, richard is the new leader — both arrive, correctly signed (the mock checks it)
  await waitUntil(() => mockGame.receivedEvents.filter((event) => event.type !== 'subscription.test').length >= 2);
  const types = mockGame.receivedEvents.map((event) => `${event.type}:${event.data.playerId ?? ''}`);
  assert.ok(types.includes('player.rank_changed:lukas'));
  assert.ok(types.includes('leaderboard.new_leader:richard'));
  await waitUntil(() => statsApi.dispatcher.countByStatus().PENDING === 0);
  const delivered = await call('GET', '/webhooks/deliveries?status=DELIVERED');
  assert.ok(delivered.body.total >= 3);
});

test('validation errors are 400 with the one error format', async () => {
  const invalid = await call('POST', '/matches', { body: { matchId: 'm_bad', playerA: 'zz-check', playerB: 'zz-check', result: 'NOT_A_RESULT' } });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.error, 'VALIDATION_ERROR');
  assert.deepEqual(Object.keys(invalid.body), ['error', 'message']);

  assert.equal((await call('POST', '/matches', { rawBody: '{oops' })).body.error, 'VALIDATION_ERROR');
  assert.equal((await call('GET', '/leaderboard?limit=0')).status, 400);
  assert.equal((await call('GET', '/players/Bad%20Name')).status, 400);
  assert.equal((await call('GET', '/nothing')).body.error, 'NOT_FOUND');
  assert.equal((await call('DELETE', '/subscriptions/sub_unknown')).body.error, 'SUBSCRIPTION_NOT_FOUND');
});

test('profile, history with filter and pagination, leaderboard with positions', async () => {
  for (const [index, [playerA, playerB, result]] of [['anna', 'bara', 'A_WIN'], ['anna', 'cyril', 'A_WIN'], ['bara', 'anna', 'A_WIN'], ['anna', 'cyril', 'DRAW']].entries()) {
    assert.equal((await call('POST', '/matches', { body: matchBody(`m_profile_${index}`, playerA, playerB, result) })).status, 201);
  }
  const profile = (await call('GET', '/players/anna')).body;
  assert.equal(profile.stats.wins, 2);
  assert.equal(profile.stats.losses, 1);
  assert.equal(profile.stats.draws, 1);
  assert.equal(profile.stats.winrate, 0.5);
  assert.equal(profile.stats.longestWinStreak, 2);
  assert.equal(typeof profile.position, 'number');

  const history = (await call('GET', '/players/anna/matches?limit=2')).body;
  assert.equal(history.total, 4);
  assert.equal(history.items.length, 2);
  assert.equal(history.items[0].matchId, 'm_profile_3', 'newest first');
  const losses = (await call('GET', '/players/anna/matches?result=LOSS')).body;
  assert.deepEqual(losses.items.map((item) => [item.matchId, item.opponentId, item.result]), [['m_profile_2', 'bara', 'LOSS']]);

  const leaderboard = (await call('GET', '/leaderboard?limit=100')).body;
  assert.deepEqual(leaderboard.items.map((entry) => entry.position), leaderboard.items.map((_, index) => index + 1));
  const bronze = (await call('GET', '/leaderboard?rank=BRONZE')).body;
  assert.ok(bronze.items.every((entry) => entry.rank === 'BRONZE'));
  assert.ok(bronze.items[0].position > 1, 'positions stay those of the whole leaderboard');
});

test('subscriber down: deliveries go RETRYING, the API itself keeps answering', async () => {
  mockGame.setAnswerOverride(503);
  try {
    const started = Date.now();
    const created = await call('POST', '/matches', { body: matchBody('m_outage', 'zoe', 'yan') });
    assert.equal(created.status, 201);
    assert.ok(Date.now() - started < 1000, 'the answer does not wait for webhooks');
    await waitUntil(() => statsApi.dispatcher.countByStatus().RETRYING > 0);
    const retrying = (await call('GET', '/webhooks/deliveries?status=RETRYING')).body;
    assert.equal(retrying.items[0].lastStatusCode, 503);
    assert.equal((await call('GET', '/health', { apiKey: null })).body.pendingDeliveries > 0, true);
  } finally {
    mockGame.setAnswerOverride(null);
  }
  await waitUntil(() => statsApi.dispatcher.countByStatus().RETRYING === 0, 4000); // the 1 s retry succeeds
});

test('rate limit: 429 with Retry-After after the limit, counted per API key', async () => {
  const limitedApi = createStatsApi(testConfig({ apiKeys: ['key-1', 'key-2'], rateLimit: { maxRequests: 3, windowMs: 60_000 } }), { store: new MemoryStore(), logger: silentLogger });
  const url = `http://localhost:${(await limitedApi.start(0)).port}`;
  try {
    for (let index = 0; index < 3; index++) {
      assert.equal((await call('GET', '/leaderboard', { apiKey: 'key-1', url })).status, 200);
    }
    const limited = await call('GET', '/leaderboard', { apiKey: 'key-1', url });
    assert.equal(limited.status, 429);
    assert.equal(limited.body.error, 'RATE_LIMITED');
    assert.ok(Number(limited.headers.get('retry-after')) > 0);
    assert.equal((await call('GET', '/leaderboard', { apiKey: 'key-2', url })).status, 200, 'another key has its own limit');
  } finally {
    await limitedApi.stop();
  }
});

test('data survives a restart (JSON file), a subscriber with another secret is rejected', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'stats-api-'));
  const config = testConfig({ dataFile: path.join(directory, 'db.json') });
  try {
    const first = createStatsApi(config, { logger: silentLogger });
    const firstUrl = `http://localhost:${(await first.start(0)).port}`;
    assert.equal((await call('POST', '/matches', { body: matchBody('m_saved', 'petr', 'pavel'), url: firstUrl })).status, 201);
    await first.stop();

    const second = createStatsApi(config, { logger: silentLogger });
    const secondUrl = `http://localhost:${(await second.start(0)).port}`;
    assert.equal((await call('GET', '/players/petr/rating', { url: secondUrl })).body.rating, 1020);
    assert.equal((await call('POST', '/matches', { body: matchBody('m_saved', 'petr', 'pavel'), url: secondUrl })).status, 200, 'still a duplicate');

    const otherSecretGame = createMockGameServer({ secret: 'another-secret', logger: silentLogger });
    const otherUrl = `http://localhost:${await otherSecretGame.start(0)}/webhooks/stats`;
    const rejected = await call('POST', '/subscriptions', { body: { url: otherUrl }, url: secondUrl });
    assert.equal(rejected.status, 400);
    assert.equal(rejected.body.error, 'WEBHOOK_URL_REJECTED');
    assert.match(rejected.body.message, /WEBHOOK_SECRET/);
    await otherSecretGame.stop();
    await second.stop();
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
