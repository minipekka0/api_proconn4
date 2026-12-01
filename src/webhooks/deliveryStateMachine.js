/**
 * State machine of one webhook delivery (one event to one subscriber URL):
 *
 *            ┌──────── 2xx ────────────────────────────▶ DELIVERED
 *   PENDING ─┼── 5xx / 408 / 429 / timeout / no answer ─▶ RETRYING ──┐ (again: 1 s, 5 s, 30 s, 2 min)
 *            └── other 4xx (400, 401, …) ──────────────▶ FAILED    ◀─┘ retries used up, or 4xx
 *                                                          │
 *   FAILED ── POST /webhooks/deliveries/{id}/retry ────────▶ PENDING   (manual retry)
 *
 * Only the transitions in ALLOWED_TRANSITIONS are possible; anything else is a programming error.
 */
export const DeliveryStatus = Object.freeze({
  PENDING: 'PENDING',
  RETRYING: 'RETRYING',
  DELIVERED: 'DELIVERED',
  FAILED: 'FAILED',
});

const ALLOWED_TRANSITIONS = Object.freeze({
  [DeliveryStatus.PENDING]: [DeliveryStatus.DELIVERED, DeliveryStatus.RETRYING, DeliveryStatus.FAILED],
  [DeliveryStatus.RETRYING]: [DeliveryStatus.DELIVERED, DeliveryStatus.RETRYING, DeliveryStatus.FAILED],
  [DeliveryStatus.DELIVERED]: [],
  [DeliveryStatus.FAILED]: [DeliveryStatus.PENDING],
});

/** Deliveries that still wait for an attempt. */
export const ACTIVE_STATUSES = Object.freeze([DeliveryStatus.PENDING, DeliveryStatus.RETRYING]);

export class InvalidTransitionError extends Error {}

export function canTransition(from, to) {
  return ALLOWED_TRANSITIONS[from]?.includes(to) ?? false;
}

/** Changes the status of a delivery (and other fields), or throws for a forbidden transition. */
export function transition(delivery, to, changes = {}) {
  if (!canTransition(delivery.status, to)) {
    throw new InvalidTransitionError(`Delivery ${delivery.deliveryId}: ${delivery.status} → ${to} is not allowed.`);
  }
  Object.assign(delivery, changes, { status: to });
  return delivery;
}

/** What an answer of the subscriber means. statusCode null = no answer (network error, timeout). */
export function classifyAttempt(statusCode) {
  if (statusCode !== null && statusCode >= 200 && statusCode < 300) return 'SUCCESS';
  if (statusCode === null || statusCode >= 500 || statusCode === 408 || statusCode === 429) return 'TEMPORARY_FAILURE';
  return 'PERMANENT_FAILURE'; // 4xx: our body or signature is wrong, sending it again will not help
}

/**
 * Decides the next state after an attempt.
 * @param {{ attempts: number, statusCode: number|null, retryDelaysMs: number[] }} options  attempts INCLUDING this one
 * @returns {{ status: string, retryInMs: number|null }}
 */
export function decideAfterAttempt({ attempts, statusCode, retryDelaysMs }) {
  const outcome = classifyAttempt(statusCode);
  if (outcome === 'SUCCESS') return { status: DeliveryStatus.DELIVERED, retryInMs: null };
  if (outcome === 'TEMPORARY_FAILURE' && attempts - 1 < retryDelaysMs.length) {
    return { status: DeliveryStatus.RETRYING, retryInMs: retryDelaysMs[attempts - 1] };
  }
  return { status: DeliveryStatus.FAILED, retryInMs: null };
}
