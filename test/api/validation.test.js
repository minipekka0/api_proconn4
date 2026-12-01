import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  validateMatchInput, validateSubscriptionInput, validatePlayerId, parseLeaderboardQuery, parseMatchHistoryQuery, parseDeliveriesQuery,
} from '../../src/middleware/validation.js';

const NOW = Date.parse('2026-12-01T12:00:00Z');
const validMatch = {
  matchId: 'm_8f3a12bc', playerA: 'richard', playerB: 'lukas', result: 'A_WIN',
  endedAt: '2026-12-01T11:20:00.000Z', startedAt: '2026-12-01T11:17:12.000Z', endReason: 'FOUR_IN_A_ROW', moveCount: 17,
};
const problemsOf = (body) => {
  try {
    validateMatchInput(body, NOW);
    return null;
  } catch (error) {
    assert.equal(error.code, 'VALIDATION_ERROR');
    assert.equal(error.httpStatus, 400);
    return error.message;
  }
};

test('a valid match is accepted and normalised; only the required fields are needed', () => {
  assert.deepEqual(validateMatchInput(validMatch, NOW), validMatch);
  const minimal = validateMatchInput({ matchId: 'm_1', playerA: 'ab_c', playerB: 'x-yz', result: 'DRAW', endedAt: '2026-12-01T12:00:00+01:00', extra: 1 }, NOW);
  assert.deepEqual(minimal, { matchId: 'm_1', playerA: 'ab_c', playerB: 'x-yz', result: 'DRAW', endedAt: '2026-12-01T11:00:00.000Z', startedAt: null, endReason: null, moveCount: null });
});

test('every problem of a match is reported at once', () => {
  const message = problemsOf({ matchId: '', playerA: 'Richard', playerB: 'lukas', result: 'WIN', endedAt: 'yesterday' });
  for (const field of ['matchId', 'playerA', 'result', 'endedAt']) {
    assert.match(message, new RegExp(`"${field}"`));
  }
});

test('business rules of a match', () => {
  assert.match(problemsOf({ ...validMatch, playerB: 'richard' }), /different players/);
  assert.match(problemsOf({ ...validMatch, endedAt: '2026-12-01T12:10:00.000Z' }), /future/);
  assert.equal(problemsOf({ ...validMatch, endedAt: '2026-12-01T12:04:00.000Z' }), null, 'small clock difference is fine');
  assert.match(problemsOf({ ...validMatch, startedAt: '2026-12-01T11:30:00.000Z' }), /startedAt/);
  assert.match(problemsOf({ ...validMatch, endReason: 'BOARD_FULL' }), /BOARD_FULL/);
  assert.match(problemsOf({ ...validMatch, result: 'DRAW' }), /BOARD_FULL/);
  assert.match(problemsOf({ ...validMatch, moveCount: 43 }), /moveCount/);
  assert.match(problemsOf({ ...validMatch, endReason: 'GAVE_UP' }), /endReason/);
  assert.match(problemsOf([]), /JSON object/);
});

test('subscription: url must be http(s); events default to all, unknown events are rejected', () => {
  assert.deepEqual(validateSubscriptionInput({ url: 'http://192.168.1.20:3000/webhooks/stats' }), {
    url: 'http://192.168.1.20:3000/webhooks/stats', events: ['player.rank_changed', 'leaderboard.new_leader'],
  });
  assert.deepEqual(validateSubscriptionInput({ url: 'https://x.test/h', events: ['leaderboard.new_leader', 'leaderboard.new_leader'] }).events, ['leaderboard.new_leader']);
  assert.throws(() => validateSubscriptionInput({ url: 'ftp://x.test' }), /url/);
  assert.throws(() => validateSubscriptionInput({ url: 'not a url' }), /url/);
  assert.throws(() => validateSubscriptionInput({ url: 'http://x.test', events: ['match.created'] }), /events/);
  assert.throws(() => validateSubscriptionInput({ url: 'http://x.test', events: [] }), /events/);
});

test('query parameters: defaults, bounds and enums (case-insensitive)', () => {
  assert.deepEqual(parseLeaderboardQuery({}), { page: 1, limit: 20, rank: null, sort: 'rating' });
  assert.deepEqual(parseLeaderboardQuery({ page: '2', limit: '100', rank: 'gold', sort: 'WINS' }), { page: 2, limit: 100, rank: 'GOLD', sort: 'wins' });
  assert.throws(() => parseLeaderboardQuery({ page: '0' }), /page/);
  assert.throws(() => parseLeaderboardQuery({ limit: '101' }), /limit/);
  assert.throws(() => parseLeaderboardQuery({ limit: '1.5' }), /limit/);
  assert.throws(() => parseLeaderboardQuery({ page: ['1', '2'] }), /page/);
  assert.throws(() => parseLeaderboardQuery({ rank: 'PLATINUM' }), /rank/);
  assert.deepEqual(parseMatchHistoryQuery({ result: 'loss' }), { page: 1, limit: 20, result: 'LOSS' });
  assert.throws(() => parseMatchHistoryQuery({ result: 'LOST' }), /result/);
  assert.deepEqual(parseDeliveriesQuery({ status: 'failed' }), { page: 1, limit: 20, status: 'FAILED' });
  assert.throws(() => validatePlayerId('Richard'), /playerId/);
});
