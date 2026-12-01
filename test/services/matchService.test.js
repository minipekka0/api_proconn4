import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MatchService } from '../../src/services/matchService.js';
import { Database } from '../../src/storage/database.js';
import { MemoryStore } from '../../src/storage/jsonFileStore.js';
import { testConfig, silentLogger, createClock } from '../helpers.js';

function setup() {
  const config = testConfig();
  const clock = createClock();
  const store = new MemoryStore();
  const database = new Database(store);
  const publishedEvents = [];
  const service = new MatchService({
    database,
    eventPublisher: { publish: (type, data) => publishedEvents.push({ type, data }) },
    eloSettings: config.elo,
    antiFarmingSettings: config.antiFarming,
    now: clock.now,
    logger: silentLogger,
  });
  let matchNumber = 0;
  const play = (playerA, playerB, result = 'A_WIN', minutesAgo = 0) => service.recordMatch({
    matchId: `m_${++matchNumber}`, playerA, playerB, result, endedAt: clock.iso(-minutesAgo * 60_000), startedAt: null, endReason: null, moveCount: null,
  });
  return { service, database, store, publishedEvents, play };
}

test('a new match: players are created with 1000, ratings and changes are returned, data is saved', async () => {
  const { database, store, play } = setup();
  const { httpStatus, body } = await play('alice', 'bob');
  assert.equal(httpStatus, 201);
  assert.deepEqual(body, { matchId: 'm_1', ratings: { alice: 1020, bob: 980 }, ratingChanges: { alice: 20, bob: -20 }, rated: true });
  assert.equal(database.players.get('alice').wins, 1);
  assert.equal(database.players.get('bob').losses, 1);
  assert.equal(store.writeCount, 1);
});

test('the same matchId again: the original answer + duplicate, ELO is not counted twice', async () => {
  const { service, database, store } = setup();
  const match = { matchId: 'm_x', playerA: 'alice', playerB: 'bob', result: 'A_WIN', endedAt: '2026-12-01T11:00:00.000Z', startedAt: null, endReason: null, moveCount: null };
  const first = await service.recordMatch(match);
  const again = await service.recordMatch({ ...match, result: 'B_WIN' }); // even with different content
  assert.equal(again.httpStatus, 200);
  assert.deepEqual(again.body, { ...first.body, duplicate: true });
  assert.equal(database.players.get('alice').rating, 1020);
  assert.equal(database.players.get('alice').gamesPlayed, 1);
  assert.equal(store.writeCount, 1, 'a duplicate changes nothing');
});

test('anti-farming: the 6th match of the same pair within 60 minutes is stored, but unrated', async () => {
  const { database, play } = setup();
  for (let index = 0; index < 5; index++) {
    assert.equal((await play('alice', 'bob', 'A_WIN', 50 - index * 10)).body.rated, true);
  }
  const ratingsBefore = { alice: database.players.get('alice').rating, bob: database.players.get('bob').rating };
  const sixth = await play('bob', 'alice', 'B_WIN', 0); // the order of the players does not matter
  assert.equal(sixth.httpStatus, 201);
  assert.equal(sixth.body.rated, false);
  assert.deepEqual(sixth.body.ratings, ratingsBefore);
  assert.deepEqual(sixth.body.ratingChanges, { alice: 0, bob: 0 });
  assert.equal(database.players.get('alice').wins, 6, 'the game still counts in the statistics');
  assert.equal(database.players.get('alice').ratedGames, 5);
  assert.equal(database.matches.get('m_6').rated, false);

  // another opponent is not affected
  assert.equal((await play('alice', 'carol')).body.rated, true);
});

test('K drops to 20 after 10 rated games', async () => {
  const { database, play } = setup();
  for (let index = 0; index < 10; index++) {
    await play('alice', `opponent${index}`, 'DRAW', 0); // different opponents: no anti-farming
  }
  assert.equal(database.players.get('alice').ratedGames, 10);
  const rating = database.players.get('alice').rating;
  const { body } = await play('alice', 'fresh', 'A_WIN');
  // alice uses K = 20, the new player still K = 40
  assert.equal(body.ratingChanges.alice, Math.round(rating + 20 * (1 - 1 / (1 + 10 ** ((1000 - rating) / 400)))) - rating);
  assert.equal(body.ratingChanges.fresh, -20);
});

test('events: new leader after the first match, rank changes when a rank border is crossed', async () => {
  const { publishedEvents, play } = setup();
  await play('alice', 'bob');
  assert.deepEqual(publishedEvents, [
    { type: 'player.rank_changed', data: { playerId: 'bob', oldRank: 'SILVER', newRank: 'BRONZE', rating: 980 } },
    { type: 'leaderboard.new_leader', data: { playerId: 'alice', rating: 1020 } },
  ]);

  publishedEvents.length = 0;
  await play('carol', 'dave');
  assert.deepEqual(publishedEvents.map((event) => event.type), ['player.rank_changed'], 'carol 1020 ties alice 1020 in rating and wins, playerId decides → alice stays the leader');

  publishedEvents.length = 0;
  await play('carol', 'erin');
  assert.deepEqual(publishedEvents.find((event) => event.type === 'leaderboard.new_leader')?.data, { playerId: 'carol', rating: 1039 });
});

test('peak rating, last match time and loading the data again', async () => {
  const { database, store, play } = setup();
  await play('alice', 'bob', 'A_WIN', 30);
  await play('carol', 'alice', 'A_WIN', 10);
  const alice = database.players.get('alice');
  assert.equal(alice.peakRating, 1020);
  assert.ok(alice.rating < alice.peakRating);

  const reloaded = new Database(store);
  await reloaded.load();
  assert.deepEqual(reloaded.players.get('alice'), alice);
  assert.equal(reloaded.getMatchesOfPlayer('alice').length, 2);
});
