/**
 * Webhook subscribers (POST / GET / DELETE /subscriptions).
 *
 * Registering a URL first sends it a SIGNED test event { "type": "subscription.test", "data": {} }:
 *   2xx                → the subscription is created (the game server answers 200 "ignored" — that is fine)
 *   no answer/timeout  → 400 WEBHOOK_URL_UNREACHABLE
 *   401 / 403          → 400 WEBHOOK_URL_REJECTED (the receiver does not accept our signature → different secrets)
 *   anything else      → 400 WEBHOOK_URL_REJECTED
 * The same URL again does not create a second subscription: the existing one is returned (200).
 * The game server calls this on every start and waits at most 2.5 s, so the test has a short timeout.
 */
import crypto from 'node:crypto';
import { ApiError, ErrorCode } from '../errors.js';
import { createEvent, EventType } from './events.js';
import { sendSignedWebhook } from './sender.js';
import { DeliveryStatus, transition } from './deliveryStateMachine.js';
import { paginate } from '../services/pagination.js';

export class SubscriptionService {
  constructor({ database, dispatcher, secret, verificationTimeoutMs, fetchImpl = fetch, now = Date.now, logger = console }) {
    this.database = database;
    this.dispatcher = dispatcher;
    this.secret = secret;
    this.verificationTimeoutMs = verificationTimeoutMs;
    this.fetchImpl = fetchImpl;
    this.now = now;
    this.logger = logger;
    /** url -> running registration, so two parallel requests for one URL cannot create two subscriptions */
    this.registrationsInProgress = new Map();
  }

  /**
   * @param {{ url: string, events: string[] }} input  validated (middleware/validation.js)
   * @returns {Promise<{ httpStatus: 200|201, body: object }>}
   */
  async register({ url, events }) {
    const running = this.registrationsInProgress.get(url);
    if (running) {
      await running.catch(() => {});
      return this.register({ url, events }); // now it either exists (→ 200) or failed (→ try again)
    }
    const registration = this.registerOnce({ url, events });
    this.registrationsInProgress.set(url, registration);
    try {
      return await registration;
    } finally {
      this.registrationsInProgress.delete(url);
    }
  }

  async registerOnce({ url, events }) {
    const existing = [...this.database.subscriptions.values()].find((subscription) => subscription.url === url);
    if (existing) {
      if (!sameItems(existing.events, events)) {
        existing.events = events;
        await this.database.save();
      }
      return { httpStatus: 200, body: toResponse(existing) };
    }

    const subscriptionId = `sub_${crypto.randomBytes(4).toString('hex')}`;
    await this.verifyUrl(url, subscriptionId);

    const subscription = { subscriptionId, url, events, createdAt: new Date(this.now()).toISOString() };
    this.database.subscriptions.set(subscriptionId, subscription);
    await this.database.save();
    this.logger.info(`[subscriptions] ${subscriptionId} registered: ${url} (${events.join(', ')})`);
    return { httpStatus: 201, body: toResponse(subscription) };
  }

  /** Sends the signed test event and throws an ApiError when the URL does not accept it. */
  async verifyUrl(url, subscriptionId) {
    const event = createEvent(EventType.SUBSCRIPTION_TEST, {}, this.now());
    const rawBody = JSON.stringify(event);
    const result = await sendSignedWebhook({
      url, rawBody, secret: this.secret, timeoutMs: this.verificationTimeoutMs, fetchImpl: this.fetchImpl, now: this.now,
    });

    // The test is kept in the delivery history too, so a failed registration can be inspected later.
    const delivery = this.dispatcher.addDelivery({ event, rawBody, subscriptionId: null, url });
    const isSuccess = result.statusCode !== null && result.statusCode >= 200 && result.statusCode < 300;
    const nowIso = new Date(this.now()).toISOString();
    transition(delivery, isSuccess ? DeliveryStatus.DELIVERED : DeliveryStatus.FAILED, {
      subscriptionId: isSuccess ? subscriptionId : null,
      attempts: 1,
      lastAttemptAt: nowIso,
      nextAttemptAt: null,
      deliveredAt: isSuccess ? nowIso : null,
      lastStatusCode: result.statusCode,
      lastError: result.error,
    });

    if (isSuccess) return;
    await this.database.save();
    this.logger.warn(`[subscriptions] test event to ${url} failed: ${result.error}`);
    if (result.statusCode === null) {
      throw new ApiError(400, ErrorCode.WEBHOOK_URL_UNREACHABLE,
        `The URL did not answer the test event (${result.error}). Is the server running and reachable from this computer?`);
    }
    if (result.statusCode === 401 || result.statusCode === 403) {
      throw new ApiError(400, ErrorCode.WEBHOOK_URL_REJECTED,
        `The URL rejected the signed test event with HTTP ${result.statusCode}. Is WEBHOOK_SECRET the same on both sides?`);
    }
    throw new ApiError(400, ErrorCode.WEBHOOK_URL_REJECTED, `The URL answered the test event with HTTP ${result.statusCode}, expected 2xx.`);
  }

  list({ page, limit }) {
    const subscriptions = [...this.database.subscriptions.values()]
      .sort((first, second) => Date.parse(first.createdAt) - Date.parse(second.createdAt))
      .map(toResponse);
    return paginate(subscriptions, { page, limit });
  }

  async remove(subscriptionId) {
    if (!this.database.subscriptions.has(subscriptionId)) {
      throw new ApiError(404, ErrorCode.SUBSCRIPTION_NOT_FOUND, 'Unknown subscription.');
    }
    this.database.subscriptions.delete(subscriptionId);
    this.dispatcher.cancelDeliveriesOf(subscriptionId);
    await this.database.save();
    this.logger.info(`[subscriptions] ${subscriptionId} deleted`);
  }
}

function toResponse({ subscriptionId, url, events, createdAt }) {
  return { subscriptionId, url, events, createdAt };
}

function sameItems(first, second) {
  return first.length === second.length && first.every((item) => second.includes(item));
}
