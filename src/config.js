/**
 * Configuration from environment variables (and from a .env file, see .env.example).
 * Secrets (API keys, webhook secret) have NO defaults in code: they must come from .env,
 * so a forgotten .env stops the server with a clear message instead of running with dev values.
 */
import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function readString(name, defaultValue) {
  const value = process.env[name];
  return value === undefined || value.trim() === '' ? defaultValue : value.trim();
}

function readNumber(name, defaultValue, { min = 0 } = {}) {
  const rawValue = readString(name, null);
  if (rawValue === null) {
    return defaultValue;
  }
  const value = Number(rawValue);
  if (!Number.isFinite(value) || value < min) {
    throw new Error(`Environment variable ${name} must be a number >= ${min}, got "${rawValue}".`);
  }
  return value;
}

function readList(name) {
  return (readString(name, '') ?? '').split(',').map((item) => item.trim()).filter(Boolean);
}

/**
 * @param {object} overrides  merged one level deep, e.g. { webhooks: { timeoutMs: 100 } } — used by tests
 */
export function loadConfig(overrides = {}) {
  const config = {
    port: readNumber('PORT', 4000),
    dataFile: path.resolve(PROJECT_ROOT, readString('DATA_FILE', './data/db.json')),

    /** Keys accepted in the X-API-Key header (comma separated in .env). */
    apiKeys: readList('API_KEYS'),
    rateLimit: {
      maxRequests: readNumber('RATE_LIMIT_PER_MINUTE', 120, { min: 1 }),
      windowMs: 60_000,
    },

    elo: {
      defaultRating: 1000,
      /** K = 40 for the first `provisionalGames` rated games of a player, then K = 20. */
      provisionalKFactor: 40,
      kFactor: 20,
      provisionalGames: 10,
    },

    antiFarming: {
      /** More than `maxMatches` matches of the same two players within `windowMinutes` → the next ones are unrated. */
      maxMatches: readNumber('ANTI_FARMING_MAX_MATCHES', 5, { min: 1 }),
      windowMinutes: readNumber('ANTI_FARMING_WINDOW_MINUTES', 60, { min: 1 }),
    },

    webhooks: {
      secret: readString('WEBHOOK_SECRET', null),
      /** Timeout of one delivery attempt. */
      timeoutMs: readNumber('WEBHOOK_TIMEOUT_MS', 3000, { min: 100 }),
      /** Delays before the 2nd, 3rd, … attempt. After the last one the delivery is FAILED. */
      retryDelaysMs: [1_000, 5_000, 30_000, 120_000],
      /** Timeout of the test event sent when a subscription is registered (the caller waits for it). */
      verificationTimeoutMs: readNumber('WEBHOOK_VERIFICATION_TIMEOUT_MS', 1500, { min: 100 }),
      /** How often the dispatcher looks for due deliveries. */
      pollIntervalMs: 500,
      /** How many finished (DELIVERED / FAILED) deliveries are kept in the history. */
      historyLimit: readNumber('DELIVERY_HISTORY_LIMIT', 1000, { min: 10 }),
    },
  };

  for (const [key, value] of Object.entries(overrides)) {
    const isSection = value && typeof value === 'object' && !Array.isArray(value);
    config[key] = isSection ? { ...config[key], ...value } : value;
  }
  return config;
}

/** Problems that must stop the server. @returns {string[]} */
export function findConfigProblems(config) {
  const problems = [];
  if (config.apiKeys.length === 0) {
    problems.push('API_KEYS is not set (comma separated list of accepted X-API-Key values)');
  }
  if (!config.webhooks.secret) {
    problems.push('WEBHOOK_SECRET is not set (shared secret for the HMAC signature of webhooks)');
  }
  return problems;
}

/** Things worth a warning, but not a reason to stop. @returns {string[]} */
export function findConfigWarnings(config) {
  const warnings = [];
  if (config.apiKeys.includes('dev-api-key') || config.webhooks.secret === 'dev-webhook-secret') {
    warnings.push('Development values (dev-api-key / dev-webhook-secret) are in use — change them for the final demo.');
  }
  if (config.webhooks.secret && config.webhooks.secret.length < 32 && config.webhooks.secret !== 'dev-webhook-secret') {
    warnings.push('WEBHOOK_SECRET is shorter than 32 characters.');
  }
  return warnings;
}
