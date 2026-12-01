/**
 * Validation of everything that comes in: request bodies, path parameters and query parameters.
 * Each function returns clean, normalised values or throws ApiError 400 VALIDATION_ERROR with
 * a message that lists ALL problems at once (easier to fix than one by one).
 */
import { validationError } from '../errors.js';
import { RANK_ORDER } from '../services/rankService.js';
import { LeaderboardSort } from '../services/leaderboardService.js';
import { PlayerResult } from '../services/statsService.js';
import { DeliveryStatus } from '../webhooks/deliveryStateMachine.js';
import { SUBSCRIBABLE_EVENT_TYPES } from '../webhooks/events.js';

export const PLAYER_ID_PATTERN = /^[a-z0-9_-]{3,20}$/;
const MATCH_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/;
const ISO_DATE_TIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;
export const MATCH_RESULTS = Object.freeze(['A_WIN', 'B_WIN', 'DRAW']);
export const END_REASONS = Object.freeze(['FOUR_IN_A_ROW', 'BOARD_FULL', 'TIMEOUT', 'DISCONNECT', 'RESIGN']);
/** 7 columns × 6 rows */
const MAX_MOVE_COUNT = 42;
/** endedAt may be a little in the future: the clocks of the two computers are never exactly the same. */
export const MAX_CLOCK_SKEW_MS = 5 * 60_000;
const MAX_URL_LENGTH = 2048;

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

// ---------------------------------------------------------------------------
// Bodies
// ---------------------------------------------------------------------------

/** POST /matches. Unknown extra fields are ignored. */
export function validateMatchInput(body, nowMs = Date.now()) {
  requireObject(body);
  const problems = [];

  if (typeof body.matchId !== 'string' || !MATCH_ID_PATTERN.test(body.matchId)) {
    problems.push('"matchId" must be a string of 1–64 characters (letters, digits, _ - . :).');
  }
  for (const field of ['playerA', 'playerB']) {
    if (typeof body[field] !== 'string' || !PLAYER_ID_PATTERN.test(body[field])) {
      problems.push(`"${field}" must match [a-z0-9_-]{3,20} (lowercase player name).`);
    }
  }
  if (typeof body.playerA === 'string' && body.playerA === body.playerB) {
    problems.push('"playerA" and "playerB" must be different players.');
  }
  if (!MATCH_RESULTS.includes(body.result)) {
    problems.push(`"result" must be one of ${MATCH_RESULTS.join(', ')}.`);
  }

  const endedAtMs = parseIsoDateTime(body.endedAt);
  if (endedAtMs === null) {
    problems.push('"endedAt" must be an ISO 8601 date-time, e.g. 2026-12-01T14:20:00.000Z.');
  } else if (endedAtMs > nowMs + MAX_CLOCK_SKEW_MS) {
    problems.push('"endedAt" cannot be in the future.');
  }
  let startedAtMs = null;
  if (body.startedAt !== undefined && body.startedAt !== null) {
    startedAtMs = parseIsoDateTime(body.startedAt);
    if (startedAtMs === null) {
      problems.push('"startedAt" must be an ISO 8601 date-time.');
    } else if (endedAtMs !== null && startedAtMs > endedAtMs) {
      problems.push('"startedAt" must not be after "endedAt".');
    }
  }

  const hasEndReason = body.endReason !== undefined && body.endReason !== null;
  if (hasEndReason && !END_REASONS.includes(body.endReason)) {
    problems.push(`"endReason" must be one of ${END_REASONS.join(', ')}.`);
  } else if (hasEndReason && MATCH_RESULTS.includes(body.result)) {
    // In Connect Four a draw happens only on a full board, and a full board without a line is a draw.
    if ((body.endReason === 'BOARD_FULL') !== (body.result === 'DRAW')) {
      problems.push('"endReason" BOARD_FULL goes only with "result" DRAW (and a DRAW only with BOARD_FULL).');
    }
  }

  const hasMoveCount = body.moveCount !== undefined && body.moveCount !== null;
  if (hasMoveCount && (!Number.isInteger(body.moveCount) || body.moveCount < 0 || body.moveCount > MAX_MOVE_COUNT)) {
    problems.push(`"moveCount" must be a whole number 0–${MAX_MOVE_COUNT}.`);
  }

  throwIfProblems(problems);
  return {
    matchId: body.matchId,
    playerA: body.playerA,
    playerB: body.playerB,
    result: body.result,
    endedAt: new Date(endedAtMs).toISOString(),
    startedAt: startedAtMs === null ? null : new Date(startedAtMs).toISOString(),
    endReason: hasEndReason ? body.endReason : null,
    moveCount: hasMoveCount ? body.moveCount : null,
  };
}

/** POST /subscriptions. `events` is optional (default: all events). */
export function validateSubscriptionInput(body) {
  requireObject(body);
  const problems = [];

  let url = null;
  if (typeof body.url !== 'string' || body.url.length > MAX_URL_LENGTH) {
    problems.push('"url" must be a string (http:// or https:// URL).');
  } else {
    try {
      const parsedUrl = new URL(body.url.trim());
      if (!['http:', 'https:'].includes(parsedUrl.protocol)) throw new Error('protocol');
      url = parsedUrl.href;
    } catch {
      problems.push('"url" must be a valid http:// or https:// URL, e.g. http://192.168.1.20:3000/webhooks/stats.');
    }
  }

  let events = [...SUBSCRIBABLE_EVENT_TYPES];
  if (body.events !== undefined) {
    const isValidList = Array.isArray(body.events) && body.events.length > 0
      && body.events.every((event) => SUBSCRIBABLE_EVENT_TYPES.includes(event));
    if (isValidList) {
      events = [...new Set(body.events)];
    } else {
      problems.push(`"events" must be a non-empty array of: ${SUBSCRIBABLE_EVENT_TYPES.join(', ')}.`);
    }
  }

  throwIfProblems(problems);
  return { url, events };
}

// ---------------------------------------------------------------------------
// Path and query parameters
// ---------------------------------------------------------------------------

export function validatePlayerId(playerId) {
  if (!PLAYER_ID_PATTERN.test(playerId)) {
    throw validationError('playerId must match [a-z0-9_-]{3,20} (lowercase player name).');
  }
  return playerId;
}

/** ?page=1&limit=20 → { page, limit }; page ≥ 1, 1 ≤ limit ≤ 100. */
export function parsePagination(query, problems) {
  return {
    page: parseInteger(query.page, { name: 'page', defaultValue: 1, min: 1, max: 1_000_000 }, problems),
    limit: parseInteger(query.limit, { name: 'limit', defaultValue: DEFAULT_PAGE_SIZE, min: 1, max: MAX_PAGE_SIZE }, problems),
  };
}

/** GET /players/{id}/matches */
export function parseMatchHistoryQuery(query) {
  const problems = [];
  const pagination = parsePagination(query, problems);
  const result = parseEnum(query.result, { name: 'result', allowed: Object.values(PlayerResult) }, problems);
  throwIfProblems(problems);
  return { ...pagination, result };
}

/** GET /leaderboard */
export function parseLeaderboardQuery(query) {
  const problems = [];
  const pagination = parsePagination(query, problems);
  const rank = parseEnum(query.rank, { name: 'rank', allowed: RANK_ORDER }, problems);
  const sort = parseEnum(query.sort, { name: 'sort', allowed: Object.values(LeaderboardSort), defaultValue: LeaderboardSort.RATING }, problems);
  throwIfProblems(problems);
  return { ...pagination, rank, sort };
}

/** GET /webhooks/deliveries */
export function parseDeliveriesQuery(query) {
  const problems = [];
  const pagination = parsePagination(query, problems);
  const status = parseEnum(query.status, { name: 'status', allowed: Object.values(DeliveryStatus) }, problems);
  throwIfProblems(problems);
  return { ...pagination, status };
}

/** GET /subscriptions */
export function parsePaginationOnly(query) {
  const problems = [];
  const pagination = parsePagination(query, problems);
  throwIfProblems(problems);
  return pagination;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function parseInteger(rawValue, { name, defaultValue, min, max }, problems) {
  if (rawValue === undefined || rawValue === '') return defaultValue;
  if (typeof rawValue !== 'string' || !/^\d+$/.test(rawValue) || Number(rawValue) < min || Number(rawValue) > max) {
    problems.push(`"${name}" must be a whole number ${min}–${max}.`);
    return defaultValue;
  }
  return Number(rawValue);
}

function parseEnum(rawValue, { name, allowed, defaultValue = null }, problems) {
  if (rawValue === undefined || rawValue === '') return defaultValue;
  const value = typeof rawValue === 'string' ? rawValue.toUpperCase() : rawValue;
  const match = allowed.find((option) => option.toUpperCase() === value);
  if (match === undefined) {
    problems.push(`"${name}" must be one of ${allowed.join(', ')}.`);
    return defaultValue;
  }
  return match;
}

function parseIsoDateTime(value) {
  if (typeof value !== 'string' || !ISO_DATE_TIME_PATTERN.test(value)) return null;
  const milliseconds = Date.parse(value);
  return Number.isNaN(milliseconds) ? null : milliseconds;
}

function requireObject(body) {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw validationError('Request body must be a JSON object (header Content-Type: application/json).');
  }
}

function throwIfProblems(problems) {
  if (problems.length > 0) {
    throw validationError(problems.join(' '));
  }
}
