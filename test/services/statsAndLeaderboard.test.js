import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getWinStreaks, getWinrate, getResultForPlayer } from '../../src/services/statsService.js';
import { buildLeaderboard, getLeaderId, getRatingPosition } from '../../src/services/leaderboardService.js';

const match = (playerA, playerB, result, endedAt) => ({ playerA, playerB, result, endedAt });

test('result from the point of view of each player', () => {
  const won = match('alice', 'bob', 'A_WIN', '2026-12-01T10:00:00Z');
  assert.equal(getResultForPlayer(won, 'alice'), 'WIN');
  assert.equal(getResultForPlayer(won, 'bob'), 'LOSS');
  assert.equal(getResultForPlayer(match('alice', 'bob', 'DRAW', '2026-12-01T10:00:00Z'), 'bob'), 'DRAW');
});

test('win streaks follow endedAt, not the order in which results arrived', () => {
  // arrived in this order, but the loss (10:30) happened between the wins
  const matches = [
    match('alice', 'bob', 'A_WIN', '2026-12-01T10:00:00Z'),
    match('alice', 'bob', 'A_WIN', '2026-12-01T11:00:00Z'),
    match('alice', 'bob', 'A_WIN', '2026-12-01T12:00:00Z'),
    match('alice', 'bob', 'B_WIN', '2026-12-01T10:30:00Z'),
    match('bob', 'alice', 'B_WIN', '2026-12-01T09:00:00Z'),
  ];
  assert.deepEqual(getWinStreaks(matches, 'alice'), { current: 2, longest: 2 });
  assert.deepEqual(getWinStreaks([], 'alice'), { current: 0, longest: 0 });
});

test('winrate is rounded to 3 decimals and 0 without games', () => {
  assert.equal(getWinrate({ wins: 2, gamesPlayed: 3 }), 0.667);
  assert.equal(getWinrate({ wins: 0, gamesPlayed: 0 }), 0);
});

const player = (playerId, rating, wins, losses, draws = 0) => ({ playerId, rating, wins, losses, draws, gamesPlayed: wins + losses + draws });
const players = [
  player('dave', 1100, 1, 0),
  player('alice', 1250, 5, 5),
  player('carol', 1250, 6, 1),
  player('bob', 980, 0, 3),
  player('erin', 1420, 9, 2),
];

test('leaderboard by rating: ties broken by wins, then playerId; positions 1..n', () => {
  const entries = buildLeaderboard(players, 'rating');
  assert.deepEqual(entries.map((entry) => entry.playerId), ['erin', 'carol', 'alice', 'dave', 'bob']);
  assert.deepEqual(entries.map((entry) => entry.position), [1, 2, 3, 4, 5]);
  assert.equal(entries[0].rank, 'DIAMOND');
  assert.equal(getLeaderId(players), 'erin');
  assert.equal(getLeaderId([]), null);
  assert.equal(getRatingPosition(players, 'dave'), 4);
});

test('leaderboard by winrate and by wins', () => {
  assert.deepEqual(buildLeaderboard(players, 'winrate').map((entry) => entry.playerId), ['dave', 'carol', 'erin', 'alice', 'bob']);
  assert.deepEqual(buildLeaderboard(players, 'wins').map((entry) => entry.playerId), ['erin', 'carol', 'alice', 'dave', 'bob']);
});
