/**
 * Every API request must carry a valid key:   X-API-Key: <key>
 * Missing or wrong key → 401 { "error": "INVALID_API_KEY", ... }
 * Accepted keys come from API_KEYS in .env (comma separated, e.g. one for each partner).
 */
import crypto from 'node:crypto';
import { ApiError, ErrorCode } from '../errors.js';

export function requireApiKey(apiKeys) {
  const acceptedKeys = apiKeys.map((key) => Buffer.from(key));

  return (request, response, next) => {
    const providedKey = request.get('X-API-Key');
    if (!providedKey) {
      return next(new ApiError(401, ErrorCode.INVALID_API_KEY, 'Missing X-API-Key header.'));
    }
    const providedBuffer = Buffer.from(providedKey);
    // timingSafeEqual: comparing takes the same time wherever the first different character is
    const isAccepted = acceptedKeys.some((key) => key.length === providedBuffer.length && crypto.timingSafeEqual(key, providedBuffer));
    if (!isAccepted) {
      return next(new ApiError(401, ErrorCode.INVALID_API_KEY, 'Wrong X-API-Key header.'));
    }
    request.apiKey = providedKey;
    return next();
  };
}
