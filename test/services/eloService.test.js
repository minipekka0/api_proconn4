import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expectedScore, getKFactor, calculateNewRatings } from '../../src/services/eloService.js';

const settings = { provisionalKFactor: 40, kFactor: 20, provisionalGames: 10 };

test('expected score: equal ratings 0.5, +400 rating ≈ 0.91, both sides add up to 1', () => {
  assert.equal(expectedScore(1000, 1000), 0.5);
  assert.ok(Math.abs(expectedScore(1400, 1000) - 0.909) < 0.001);
  assert.ok(Math.abs(expectedScore(1234, 987) + expectedScore(987, 1234) - 1) < 1e-12);
});

test('K = 40 for the first 10 rated games, then 20', () => {
  assert.equal(getKFactor(0, settings), 40);
  assert.equal(getKFactor(9, settings), 40);
  assert.equal(getKFactor(10, settings), 20);
});

test('new players, equal ratings: the winner +20, the loser -20 (K = 40)', () => {
  assert.deepEqual(
    calculateNewRatings({ ratingA: 1000, ratingB: 1000, ratedGamesA: 0, ratedGamesB: 0, result: 'A_WIN' }, settings),
    { newRatingA: 1020, newRatingB: 980, changeA: 20, changeB: -20 },
  );
  assert.deepEqual(
    calculateNewRatings({ ratingA: 1000, ratingB: 1000, ratedGamesA: 0, ratedGamesB: 0, result: 'B_WIN' }, settings),
    { newRatingA: 980, newRatingB: 1020, changeA: -20, changeB: 20 },
  );
});

test('a draw between equal players changes nothing, a draw against a stronger player gains', () => {
  assert.deepEqual(
    calculateNewRatings({ ratingA: 1000, ratingB: 1000, ratedGamesA: 20, ratedGamesB: 20, result: 'DRAW' }, settings),
    { newRatingA: 1000, newRatingB: 1000, changeA: 0, changeB: 0 },
  );
  const { changeA, changeB } = calculateNewRatings({ ratingA: 1000, ratingB: 1200, ratedGamesA: 20, ratedGamesB: 20, result: 'DRAW' }, settings);
  assert.ok(changeA > 0 && changeB < 0);
});

test('the underdog gains more for a win than the favourite; each player uses their own K', () => {
  const underdogWins = calculateNewRatings({ ratingA: 1000, ratingB: 1400, ratedGamesA: 20, ratedGamesB: 20, result: 'A_WIN' }, settings);
  const favouriteWins = calculateNewRatings({ ratingA: 1400, ratingB: 1000, ratedGamesA: 20, ratedGamesB: 20, result: 'A_WIN' }, settings);
  assert.equal(underdogWins.changeA, 18); // 20 · (1 − 0.0909) = 18.18
  assert.equal(favouriteWins.changeA, 2); // 20 · (1 − 0.9091) = 1.82
  const mixedK = calculateNewRatings({ ratingA: 1000, ratingB: 1000, ratedGamesA: 0, ratedGamesB: 50, result: 'A_WIN' }, settings);
  assert.deepEqual([mixedK.changeA, mixedK.changeB], [20, -10]);
});

test('an unknown result is a programming error', () => {
  assert.throws(() => calculateNewRatings({ ratingA: 1000, ratingB: 1000, ratedGamesA: 0, ratedGamesB: 0, result: 'X' }, settings));
});
