import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getRank } from '../../src/services/rankService.js';

test('rank borders: BRONZE < 1000 ≤ SILVER < 1200 ≤ GOLD < 1400 ≤ DIAMOND', () => {
  const cases = [[-50, 'BRONZE'], [999, 'BRONZE'], [1000, 'SILVER'], [1199, 'SILVER'], [1200, 'GOLD'], [1399, 'GOLD'], [1400, 'DIAMOND'], [2500, 'DIAMOND']];
  for (const [rating, rank] of cases) {
    assert.equal(getRank(rating), rank, `rating ${rating}`);
  }
});
