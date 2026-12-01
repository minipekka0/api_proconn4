/**
 * Rate limit per API key with a SLIDING window: at most `maxRequests` requests in any `windowMs`.
 * (A fixed window would allow 2× the limit around the boundary of two minutes.)
 *
 * Every answer gets   X-RateLimit-Limit, X-RateLimit-Remaining
 * Over the limit  →   429 { "error": "RATE_LIMITED", ... }  +  Retry-After: <seconds>
 *
 * Must run after requireApiKey (uses request.apiKey).
 */
import { ApiError, ErrorCode } from '../errors.js';

export function rateLimitPerApiKey({ maxRequests, windowMs, now = Date.now }) {
  /** apiKey -> times (ms) of the requests inside the current window, oldest first */
  const requestTimesByKey = new Map();

  return (request, response, next) => {
    const nowMs = now();
    const requestTimes = (requestTimesByKey.get(request.apiKey) ?? []).filter((time) => nowMs - time < windowMs);
    requestTimesByKey.set(request.apiKey, requestTimes);

    response.set('X-RateLimit-Limit', String(maxRequests));
    if (requestTimes.length >= maxRequests) {
      const retryAfterSeconds = Math.max(1, Math.ceil((requestTimes[0] + windowMs - nowMs) / 1000));
      response.set('X-RateLimit-Remaining', '0');
      return next(new ApiError(429, ErrorCode.RATE_LIMITED,
        `Too many requests: at most ${maxRequests} per ${windowMs / 1000} s for one API key. Try again in ${retryAfterSeconds} s.`,
        { 'Retry-After': String(retryAfterSeconds) }));
    }
    requestTimes.push(nowMs);
    response.set('X-RateLimit-Remaining', String(maxRequests - requestTimes.length));
    return next();
  };
}
