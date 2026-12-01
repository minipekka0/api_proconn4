/**
 * Webhook dispatcher: a persisted queue of deliveries.
 *
 *  - publish(type, data) creates one PENDING delivery for every subscriber of that event type.
 *    Nothing is sent yet — the caller saves the database and answers its HTTP request first.
 *  - processDueDeliveries() sends every delivery whose time has come (also every `pollIntervalMs`),
 *    and moves it through the state machine (deliveryStateMachine.js).
 *  - The deliveries are part of the database (JSON file), so after a restart the PENDING / RETRYING
 *    ones are simply sent again. The game server deduplicates by eventId, so a repeat is harmless.
 *  - A slow or dead subscriber never blocks the API: sending runs in the background.
 */
import crypto from 'node:crypto';
import { createEvent } from './events.js';
import { sendSignedWebhook } from './sender.js';
import { DeliveryStatus, ACTIVE_STATUSES, transition, decideAfterAttempt } from './deliveryStateMachine.js';
import { paginate } from '../services/pagination.js';
import { ApiError, ErrorCode } from '../errors.js';

const MAX_PARALLEL_DELIVERIES = 5;

export class WebhookDispatcher {
  constructor({ database, secret, timeoutMs, retryDelaysMs, pollIntervalMs, historyLimit, fetchImpl = fetch, now = Date.now, logger = console }) {
    this.database = database;
    this.secret = secret;
    this.timeoutMs = timeoutMs;
    this.retryDelaysMs = retryDelaysMs;
    this.pollIntervalMs = pollIntervalMs;
    this.historyLimit = historyLimit;
    this.fetchImpl = fetchImpl;
    this.now = now;
    this.logger = logger;

    this.intervalId = null;
    this.isProcessing = false;
    this.isProcessingRequested = false;
    this.currentRound = Promise.resolve();
  }

  start() {
    this.intervalId = setInterval(() => this.processDueDeliveries(), this.pollIntervalMs);
    this.processSoon(); // deliveries left from before a restart
  }

  /** Stops the timer and waits for the running round (so tests and shutdown end cleanly). */
  async stop() {
    clearInterval(this.intervalId);
    this.intervalId = null;
    await this.currentRound;
  }

  /** Queues an event for every subscriber of its type. Returns the event. */
  publish(type, data) {
    const event = createEvent(type, data, this.now());
    const rawBody = JSON.stringify(event);
    for (const subscription of this.database.subscriptions.values()) {
      if (subscription.events.includes(type)) {
        this.addDelivery({ event, rawBody, subscriptionId: subscription.subscriptionId, url: subscription.url });
      }
    }
    return event;
  }

  addDelivery({ event, rawBody, subscriptionId, url }) {
    const delivery = {
      deliveryId: `dlv_${crypto.randomBytes(6).toString('hex')}`,
      eventId: event.eventId,
      eventType: event.type,
      subscriptionId,
      url,
      body: rawBody,
      status: DeliveryStatus.PENDING,
      attempts: 0,
      createdAt: new Date(this.now()).toISOString(),
      lastAttemptAt: null,
      nextAttemptAt: new Date(this.now()).toISOString(),
      deliveredAt: null,
      lastStatusCode: null,
      lastError: null,
    };
    this.database.deliveries.set(delivery.deliveryId, delivery);
    return delivery;
  }

  /** Start a round right after the current call stack (i.e. after the HTTP answer was sent). */
  processSoon() {
    setImmediate(() => this.processDueDeliveries());
  }

  /** Sends all due deliveries. Only one round runs at a time; a request during a round runs one more. */
  processDueDeliveries() {
    if (this.isProcessing) {
      this.isProcessingRequested = true;
      return this.currentRound;
    }
    this.isProcessing = true;
    this.currentRound = (async () => {
      try {
        do {
          this.isProcessingRequested = false;
          const dueDeliveries = this.getDueDeliveries();
          for (let index = 0; index < dueDeliveries.length; index += MAX_PARALLEL_DELIVERIES) {
            await Promise.all(dueDeliveries.slice(index, index + MAX_PARALLEL_DELIVERIES).map((delivery) => this.attempt(delivery)));
          }
          if (dueDeliveries.length > 0) {
            this.pruneHistory();
            await this.database.save().catch((error) => this.logger.error('[webhooks] could not save deliveries:', error.message));
          }
        } while (this.isProcessingRequested);
      } catch (error) {
        this.logger.error('[webhooks] unexpected error while delivering:', error);
      } finally {
        this.isProcessing = false;
      }
    })();
    return this.currentRound;
  }

  getDueDeliveries() {
    const nowMs = this.now();
    return [...this.database.deliveries.values()]
      .filter((delivery) => ACTIVE_STATUSES.includes(delivery.status) && Date.parse(delivery.nextAttemptAt) <= nowMs)
      .sort((first, second) => Date.parse(first.createdAt) - Date.parse(second.createdAt));
  }

  /** One HTTP attempt + the state change it causes. */
  async attempt(delivery) {
    const result = await sendSignedWebhook({
      url: delivery.url,
      rawBody: delivery.body,
      secret: this.secret,
      timeoutMs: this.timeoutMs,
      fetchImpl: this.fetchImpl,
      now: this.now,
    });
    if (!ACTIVE_STATUSES.includes(delivery.status)) {
      return; // cancelled meanwhile (subscription deleted)
    }
    const attempts = delivery.attempts + 1;
    const { status, retryInMs } = decideAfterAttempt({ attempts, statusCode: result.statusCode, retryDelaysMs: this.retryDelaysMs });
    const nowIso = new Date(this.now()).toISOString();
    transition(delivery, status, {
      attempts,
      lastAttemptAt: nowIso,
      lastStatusCode: result.statusCode,
      lastError: result.error,
      nextAttemptAt: retryInMs === null ? null : new Date(this.now() + retryInMs).toISOString(),
      deliveredAt: status === DeliveryStatus.DELIVERED ? nowIso : null,
    });

    const description = `${delivery.eventType} ${delivery.eventId} → ${delivery.url}`;
    if (status === DeliveryStatus.DELIVERED) {
      this.logger.info(`[webhooks] ${description}: delivered (attempt ${attempts}, HTTP ${result.statusCode})`);
    } else if (status === DeliveryStatus.RETRYING) {
      this.logger.warn(`[webhooks] ${description}: attempt ${attempts} failed (${result.error}), retry in ${retryInMs / 1000} s`);
    } else {
      this.logger.error(`[webhooks] ${description}: FAILED after ${attempts} attempt(s): ${result.error}`);
    }
  }

  /** FAILED → PENDING, with a fresh retry schedule (POST /webhooks/deliveries/{id}/retry). */
  retryDelivery(deliveryId) {
    const delivery = this.database.deliveries.get(deliveryId);
    if (!delivery) {
      throw new ApiError(404, ErrorCode.DELIVERY_NOT_FOUND, 'Unknown delivery.');
    }
    if (delivery.status !== DeliveryStatus.FAILED) {
      throw new ApiError(409, ErrorCode.INVALID_STATE, `Only FAILED deliveries can be retried, this one is ${delivery.status}.`);
    }
    if (delivery.subscriptionId && !this.database.subscriptions.has(delivery.subscriptionId)) {
      throw new ApiError(409, ErrorCode.INVALID_STATE, 'The subscription of this delivery was deleted.');
    }
    return transition(delivery, DeliveryStatus.PENDING, { attempts: 0, nextAttemptAt: new Date(this.now()).toISOString() });
  }

  /** A deleted subscription gets nothing more: its waiting deliveries end as FAILED. */
  cancelDeliveriesOf(subscriptionId) {
    for (const delivery of this.database.deliveries.values()) {
      if (delivery.subscriptionId === subscriptionId && ACTIVE_STATUSES.includes(delivery.status)) {
        transition(delivery, DeliveryStatus.FAILED, { nextAttemptAt: null, lastError: 'Subscription was deleted.' });
      }
    }
  }

  /** Keeps only the newest `historyLimit` finished deliveries; waiting ones are never removed. */
  pruneHistory() {
    const finished = [...this.database.deliveries.values()]
      .filter((delivery) => !ACTIVE_STATUSES.includes(delivery.status))
      .sort((first, second) => Date.parse(second.createdAt) - Date.parse(first.createdAt));
    finished.slice(this.historyLimit).forEach((delivery) => this.database.deliveries.delete(delivery.deliveryId));
  }

  /** GET /webhooks/deliveries — newest first, without the raw body. */
  listDeliveries({ status, page, limit }) {
    const deliveries = [...this.database.deliveries.values()]
      .filter((delivery) => !status || delivery.status === status)
      .sort((first, second) => Date.parse(second.createdAt) - Date.parse(first.createdAt))
      .map(({ body, ...delivery }) => delivery);
    return paginate(deliveries, { page, limit });
  }

  countByStatus() {
    const counts = Object.fromEntries(Object.values(DeliveryStatus).map((status) => [status, 0]));
    this.database.deliveries.forEach((delivery) => { counts[delivery.status] += 1; });
    return counts;
  }
}
