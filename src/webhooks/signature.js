/**
 * HMAC-SHA256 signature of webhooks (the same scheme the game server verifies):
 *
 *   X-Webhook-Timestamp: 1796134800                       unix time in seconds
 *   X-Webhook-Signature: sha256=<hex>                     HMAC-SHA256(secret, `${timestamp}.${rawBody}`)
 *
 * IMPORTANT: sign exactly the string that is sent as the body (JSON.stringify once, use it for both).
 * The timestamp is part of the signed text, so the receiver can reject old (replayed) requests.
 */
import crypto from 'node:crypto';

export const TIMESTAMP_HEADER = 'X-Webhook-Timestamp';
export const SIGNATURE_HEADER = 'X-Webhook-Signature';
export const MAX_TIMESTAMP_AGE_SECONDS = 300;

export function createSignature(secret, timestampSeconds, rawBody) {
  return `sha256=${crypto.createHmac('sha256', secret).update(`${timestampSeconds}.${rawBody}`).digest('hex')}`;
}

/** Headers for one delivery attempt. A retry gets a NEW timestamp (and signature), the body stays the same. */
export function createSignatureHeaders(secret, rawBody, nowMs = Date.now()) {
  const timestampSeconds = Math.floor(nowMs / 1000);
  return {
    [TIMESTAMP_HEADER]: String(timestampSeconds),
    [SIGNATURE_HEADER]: createSignature(secret, timestampSeconds, rawBody),
  };
}

/**
 * Receiver side (used by dev/mock-game-server.js and the tests).
 * @returns {{ ok: true } | { ok: false, reason: string }}
 */
export function verifySignature({ secret, rawBody, signatureHeader, timestampHeader, nowMs = Date.now() }) {
  if (!signatureHeader || !timestampHeader) {
    return { ok: false, reason: `Missing ${SIGNATURE_HEADER} or ${TIMESTAMP_HEADER} header.` };
  }
  const timestampSeconds = Number(timestampHeader);
  if (!Number.isInteger(timestampSeconds)) {
    return { ok: false, reason: `${TIMESTAMP_HEADER} must be unix time in seconds.` };
  }
  if (Math.abs(nowMs / 1000 - timestampSeconds) > MAX_TIMESTAMP_AGE_SECONDS) {
    return { ok: false, reason: `Timestamp is more than ${MAX_TIMESTAMP_AGE_SECONDS} s away from the current time.` };
  }
  const expected = Buffer.from(createSignature(secret, timestampSeconds, rawBody));
  const received = Buffer.from(String(signatureHeader));
  const isValid = expected.length === received.length && crypto.timingSafeEqual(expected, received);
  return isValid ? { ok: true } : { ok: false, reason: 'Invalid signature.' };
}
