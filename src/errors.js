/**
 * Every error answer of the API has the same shape:
 *   { "error": "VALIDATION_ERROR", "message": "Human readable explanation." }
 *
 * Services and routes throw an ApiError; middleware/errorHandler.js turns it into the response.
 */
export const ErrorCode = Object.freeze({
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  INVALID_API_KEY: 'INVALID_API_KEY',
  RATE_LIMITED: 'RATE_LIMITED',
  NOT_FOUND: 'NOT_FOUND',
  PLAYER_NOT_FOUND: 'PLAYER_NOT_FOUND',
  SUBSCRIPTION_NOT_FOUND: 'SUBSCRIPTION_NOT_FOUND',
  DELIVERY_NOT_FOUND: 'DELIVERY_NOT_FOUND',
  INVALID_STATE: 'INVALID_STATE',
  WEBHOOK_URL_UNREACHABLE: 'WEBHOOK_URL_UNREACHABLE',
  WEBHOOK_URL_REJECTED: 'WEBHOOK_URL_REJECTED',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
});

export class ApiError extends Error {
  /**
   * @param {number} httpStatus
   * @param {string} code     one of ErrorCode
   * @param {string} message
   * @param {object} [headers] extra response headers (e.g. Retry-After)
   */
  constructor(httpStatus, code, message, headers = {}) {
    super(message);
    this.name = 'ApiError';
    this.httpStatus = httpStatus;
    this.code = code;
    this.headers = headers;
  }

  toBody() {
    return { error: this.code, message: this.message };
  }
}

export const validationError = (message) => new ApiError(400, ErrorCode.VALIDATION_ERROR, message);
export const playerNotFound = () => new ApiError(404, ErrorCode.PLAYER_NOT_FOUND, 'Unknown player.');
