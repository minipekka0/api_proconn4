import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSignature, createSignatureHeaders, verifySignature } from '../../src/webhooks/signature.js';

test('test vector from docs/partner-contract.md (the game server has the same test)', () => {
  const body = '{"eventId":"evt_test_vector","type":"player.rank_changed","occurredAt":"2026-12-01T14:20:00.000Z","data":{"playerId":"richard","oldRank":"SILVER","newRank":"GOLD","rating":1205}}';
  assert.equal(createSignature('test-vector-secret', 1796134800, body), 'sha256=0d157ae554ea49eb4ce69e34b1496f4e573c548d9dd244448b9024fde796f59e');
});

test('headers created by us are accepted by the receiver check', () => {
  const body = JSON.stringify({ eventId: 'evt_1', type: 'x', data: {} });
  const nowMs = Date.parse('2026-12-01T12:00:00Z');
  const headers = createSignatureHeaders('secret', body, nowMs);
  assert.equal(headers['X-Webhook-Timestamp'], String(nowMs / 1000));
  const verify = (overrides) => verifySignature({
    secret: 'secret', rawBody: body, signatureHeader: headers['X-Webhook-Signature'], timestampHeader: headers['X-Webhook-Timestamp'], nowMs, ...overrides,
  });
  assert.equal(verify({}).ok, true);
  assert.equal(verify({ rawBody: body.replace('evt_1', 'evt_2') }).ok, false, 'changed body');
  assert.equal(verify({ secret: 'other' }).ok, false, 'other secret');
  assert.equal(verify({ nowMs: nowMs + 301_000 }).ok, false, 'older than 300 s');
  assert.equal(verify({ signatureHeader: undefined }).ok, false, 'missing header');
});
