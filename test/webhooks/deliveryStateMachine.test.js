import { test } from 'node:test';
import assert from 'node:assert/strict';
import { transition, canTransition, decideAfterAttempt, InvalidTransitionError } from '../../src/webhooks/deliveryStateMachine.js';

const delays = [1000, 5000, 30000, 120000];

test('allowed and forbidden transitions', () => {
  assert.ok(canTransition('PENDING', 'DELIVERED'));
  assert.ok(canTransition('PENDING', 'RETRYING'));
  assert.ok(canTransition('RETRYING', 'FAILED'));
  assert.ok(canTransition('FAILED', 'PENDING'), 'manual retry');
  assert.ok(!canTransition('DELIVERED', 'PENDING'));
  assert.ok(!canTransition('DELIVERED', 'FAILED'));
  assert.throws(() => transition({ deliveryId: 'd', status: 'DELIVERED' }, 'RETRYING'), InvalidTransitionError);
});

test('5xx / timeout: retry after 1 s, 5 s, 30 s, 2 min, then FAILED', () => {
  const decisions = [1, 2, 3, 4, 5].map((attempts) => decideAfterAttempt({ attempts, statusCode: 503, retryDelaysMs: delays }));
  assert.deepEqual(decisions.map((decision) => decision.status), ['RETRYING', 'RETRYING', 'RETRYING', 'RETRYING', 'FAILED']);
  assert.deepEqual(decisions.map((decision) => decision.retryInMs), [1000, 5000, 30000, 120000, null]);
  assert.equal(decideAfterAttempt({ attempts: 1, statusCode: null, retryDelaysMs: delays }).status, 'RETRYING', 'no answer');
  assert.equal(decideAfterAttempt({ attempts: 1, statusCode: 429, retryDelaysMs: delays }).status, 'RETRYING');
});

test('2xx is DELIVERED, 400 / 401 are FAILED right away (do not repeat)', () => {
  assert.equal(decideAfterAttempt({ attempts: 1, statusCode: 200, retryDelaysMs: delays }).status, 'DELIVERED');
  assert.equal(decideAfterAttempt({ attempts: 1, statusCode: 400, retryDelaysMs: delays }).status, 'FAILED');
  assert.equal(decideAfterAttempt({ attempts: 1, statusCode: 401, retryDelaysMs: delays }).status, 'FAILED');
});
