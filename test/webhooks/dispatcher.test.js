import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WebhookDispatcher } from '../../src/webhooks/dispatcher.js';
import { Database } from '../../src/storage/database.js';
import { MemoryStore } from '../../src/storage/jsonFileStore.js';
import { verifySignature } from '../../src/webhooks/signature.js';
import { silentLogger, createClock } from '../helpers.js';

const SECRET = 'secret';

/** fetch replacement: answers with the given statuses one after another and remembers the requests. */
function fakeFetch(statuses) {
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push({ url, ...options });
    const status = statuses.length > 1 ? statuses.shift() : statuses[0];
    if (status === 'DOWN') throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
    return new Response('{"status":"accepted"}', { status });
  };
  return { fetchImpl, requests };
}

function setup(statuses, { store = new MemoryStore() } = {}) {
  const clock = createClock();
  const database = new Database(store);
  database.subscriptions.set('sub_1', { subscriptionId: 'sub_1', url: 'http://game.test/webhooks/stats', events: ['player.rank_changed', 'leaderboard.new_leader'] });
  database.subscriptions.set('sub_2', { subscriptionId: 'sub_2', url: 'http://other.test/hook', events: ['leaderboard.new_leader'] });
  const fake = fakeFetch(statuses);
  const dispatcher = new WebhookDispatcher({
    database, secret: SECRET, timeoutMs: 100, retryDelaysMs: [1000, 5000, 30000, 120000], pollIntervalMs: 1000, historyLimit: 100,
    fetchImpl: fake.fetchImpl, now: clock.now, logger: silentLogger,
  });
  return { dispatcher, database, clock, requests: fake.requests, store };
}

const deliveries = (database) => [...database.deliveries.values()];

test('publish creates one PENDING delivery per subscriber of the event type, nothing is sent yet', () => {
  const { dispatcher, database, requests } = setup([200]);
  dispatcher.publish('player.rank_changed', { playerId: 'a' });
  dispatcher.publish('leaderboard.new_leader', { playerId: 'a', rating: 1020 });
  assert.equal(database.deliveries.size, 3);
  assert.ok(deliveries(database).every((delivery) => delivery.status === 'PENDING'));
  assert.equal(requests.length, 0);
});

test('a delivery is signed exactly over the body that is sent', async () => {
  const { dispatcher, database, requests, clock } = setup([200]);
  const event = dispatcher.publish('player.rank_changed', { playerId: 'a', oldRank: 'SILVER', newRank: 'GOLD', rating: 1205 });
  await dispatcher.processDueDeliveries();

  assert.equal(deliveries(database)[0].status, 'DELIVERED');
  const [request] = requests;
  assert.equal(request.body, JSON.stringify(event));
  assert.equal(verifySignature({
    secret: SECRET, rawBody: request.body, signatureHeader: request.headers['X-Webhook-Signature'],
    timestampHeader: request.headers['X-Webhook-Timestamp'], nowMs: clock.now(),
  }).ok, true);
});

test('subscriber down: RETRYING after 1 s, 5 s, 30 s, 2 min, then FAILED; every retry has a fresh timestamp', async () => {
  const { dispatcher, database, clock, requests } = setup(['DOWN']);
  dispatcher.publish('player.rank_changed', { playerId: 'a' });
  const [delivery] = deliveries(database);

  await dispatcher.processDueDeliveries();
  assert.equal(delivery.status, 'RETRYING');
  assert.equal(delivery.lastError, 'ECONNREFUSED');

  clock.advance(500); // not yet
  await dispatcher.processDueDeliveries();
  assert.equal(delivery.attempts, 1);

  for (const delayMs of [500, 5000, 30000]) {
    clock.advance(delayMs);
    await dispatcher.processDueDeliveries();
    assert.equal(delivery.status, 'RETRYING');
  }
  assert.equal(delivery.attempts, 4);
  clock.advance(120000);
  await dispatcher.processDueDeliveries();
  assert.equal(delivery.status, 'FAILED');
  assert.equal(delivery.attempts, 5);
  assert.equal(delivery.nextAttemptAt, null);
  assert.notEqual(requests[0].headers['X-Webhook-Timestamp'], requests[4].headers['X-Webhook-Timestamp']);
});

test('the subscriber comes back during the retries → DELIVERED', async () => {
  const { dispatcher, database, clock } = setup([503, 503, 200]);
  dispatcher.publish('player.rank_changed', { playerId: 'a' });
  await dispatcher.processDueDeliveries();
  clock.advance(1000);
  await dispatcher.processDueDeliveries();
  clock.advance(5000);
  await dispatcher.processDueDeliveries();
  const [delivery] = deliveries(database);
  assert.equal(delivery.status, 'DELIVERED');
  assert.equal(delivery.attempts, 3);
  assert.ok(delivery.deliveredAt);
});

test('401 from the subscriber: FAILED at once, no retry', async () => {
  const { dispatcher, database, requests } = setup([401]);
  dispatcher.publish('player.rank_changed', { playerId: 'a' });
  await dispatcher.processDueDeliveries();
  assert.equal(deliveries(database)[0].status, 'FAILED');
  assert.equal(requests.length, 1);
});

test('the queue is saved: after a restart waiting deliveries are sent again', async () => {
  const store = new MemoryStore();
  const first = setup(['DOWN'], { store });
  first.dispatcher.publish('player.rank_changed', { playerId: 'a' });
  await first.dispatcher.processDueDeliveries(); // fails → RETRYING, saved
  assert.equal((await store.read()).deliveries[0].status, 'RETRYING');

  const restarted = setup([200], { store });
  await restarted.database.load();
  restarted.clock.advance(1000);
  await restarted.dispatcher.processDueDeliveries();
  assert.equal(deliveries(restarted.database)[0].status, 'DELIVERED');
});

test('manual retry of a FAILED delivery, and deleting a subscription cancels its waiting deliveries', async () => {
  const { dispatcher, database } = setup([400, 200]);
  dispatcher.publish('player.rank_changed', { playerId: 'a' });
  await dispatcher.processDueDeliveries();
  const [delivery] = deliveries(database);
  assert.equal(delivery.status, 'FAILED');

  assert.throws(() => dispatcher.retryDelivery('dlv_unknown'), /Unknown delivery/);
  dispatcher.retryDelivery(delivery.deliveryId);
  assert.equal(delivery.status, 'PENDING');
  await dispatcher.processDueDeliveries();
  assert.equal(delivery.status, 'DELIVERED');
  assert.throws(() => dispatcher.retryDelivery(delivery.deliveryId), /Only FAILED/);

  dispatcher.publish('leaderboard.new_leader', { playerId: 'a', rating: 1 });
  database.subscriptions.delete('sub_2');
  dispatcher.cancelDeliveriesOf('sub_2');
  const cancelled = deliveries(database).find((item) => item.subscriptionId === 'sub_2');
  assert.equal(cancelled.status, 'FAILED');
  assert.equal(cancelled.lastError, 'Subscription was deleted.');
});

test('history keeps only the newest finished deliveries, waiting ones are never removed', async () => {
  const { dispatcher, database, clock } = setup([200]);
  dispatcher.historyLimit = 3;
  for (let index = 0; index < 5; index++) {
    dispatcher.publish('player.rank_changed', { playerId: `p${index}` });
    clock.advance(10);
  }
  await dispatcher.processDueDeliveries();
  assert.equal(database.deliveries.size, 3);
  const page = dispatcher.listDeliveries({ page: 1, limit: 2, status: 'DELIVERED' });
  assert.equal(page.total, 3);
  assert.equal(page.items.length, 2);
  assert.equal(page.items[0].body, undefined, 'the raw body is not listed');
});
