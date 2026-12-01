import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkMatchRated } from '../../src/services/antiFarmingService.js';

const settings = { maxMatches: 5, windowMinutes: 60 };
const minutesBefore = (iso, minutes) => new Date(Date.parse(iso) - minutes * 60_000).toISOString();
const END = '2026-12-01T12:00:00.000Z';

test('up to 5 earlier matches within 60 minutes: still rated', () => {
  const previous = [10, 20, 30, 40].map((minutes) => ({ endedAt: minutesBefore(END, minutes) }));
  assert.deepEqual(checkMatchRated({ previousPairMatches: previous, endedAt: END, settings }), { rated: true, matchesInWindow: 4 });
});

test('5 earlier matches within 60 minutes: the 6th is unrated', () => {
  const previous = [5, 15, 25, 35, 45].map((minutes) => ({ endedAt: minutesBefore(END, minutes) }));
  assert.deepEqual(checkMatchRated({ previousPairMatches: previous, endedAt: END, settings }), { rated: false, matchesInWindow: 5 });
});

test('matches older than the window do not count', () => {
  const previous = [5, 15, 25, 35, 61, 120].map((minutes) => ({ endedAt: minutesBefore(END, minutes) }));
  assert.equal(checkMatchRated({ previousPairMatches: previous, endedAt: END, settings }).rated, true);
});
