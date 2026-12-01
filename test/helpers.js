/** Shared test helpers (this file contains no tests). */
import { loadConfig } from '../src/config.js';

export const silentLogger = { info() {}, warn() {}, error() {} };

/** Configuration for tests: no .env needed, short timeouts. */
export function testConfig(overrides = {}) {
  return loadConfig({
    apiKeys: ['test-key'],
    port: 0,
    ...overrides,
    webhooks: { secret: 'test-secret', timeoutMs: 1000, verificationTimeoutMs: 1000, pollIntervalMs: 20, ...overrides.webhooks },
  });
}

/** A clock that tests move by hand. */
export function createClock(startIso = '2026-12-01T12:00:00.000Z') {
  let currentMs = Date.parse(startIso);
  return {
    now: () => currentMs,
    advance: (milliseconds) => { currentMs += milliseconds; },
    iso: (offsetMs = 0) => new Date(currentMs + offsetMs).toISOString(),
  };
}
