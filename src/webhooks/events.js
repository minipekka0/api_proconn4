/**
 * Webhook events and their common envelope:
 *   { "eventId": "evt_91c2f0aa…", "type": "player.rank_changed", "occurredAt": "2026-12-01T14:20:01.000Z", "data": { ... } }
 */
import crypto from 'node:crypto';

export const EventType = Object.freeze({
  RANK_CHANGED: 'player.rank_changed',
  NEW_LEADER: 'leaderboard.new_leader',
  /** Sent only once, when a subscription is registered, to check that the URL works. */
  SUBSCRIPTION_TEST: 'subscription.test',
});

/** Events a subscriber can choose in POST /subscriptions. */
export const SUBSCRIBABLE_EVENT_TYPES = Object.freeze([EventType.RANK_CHANGED, EventType.NEW_LEADER]);

export function createEvent(type, data, nowMs = Date.now()) {
  return {
    eventId: `evt_${crypto.randomBytes(6).toString('hex')}`,
    type,
    occurredAt: new Date(nowMs).toISOString(),
    data,
  };
}
