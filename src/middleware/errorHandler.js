/**
 * Turns every error into the one error format of the API:  { "error": "CODE", "message": "..." }
 */
import { ApiError, ErrorCode, validationError } from '../errors.js';

/** Wraps an async route handler so a rejected promise reaches the error handler (Express 4 does not do it). */
export const asyncHandler = (handler) => (request, response, next) => {
  Promise.resolve(handler(request, response, next)).catch(next);
};

export function notFoundHandler(request, response, next) {
  next(new ApiError(404, ErrorCode.NOT_FOUND, `${request.method} ${request.path} does not exist.`));
}

export function createErrorHandler(logger = console) {
  // Express recognises an error handler by its 4 parameters, so `next` must stay.
  // eslint-disable-next-line no-unused-vars
  return (error, request, response, next) => {
    let apiError = error;
    if (!(error instanceof ApiError)) {
      if (error.type === 'entity.parse.failed') {
        apiError = validationError('Request body is not valid JSON.');
      } else if (error.type === 'entity.too.large' || error.status === 413) {
        apiError = new ApiError(413, ErrorCode.PAYLOAD_TOO_LARGE, 'Request body is too large.');
      } else {
        logger.error(`[http] ${request.method} ${request.path} failed:`, error);
        apiError = new ApiError(500, ErrorCode.INTERNAL_ERROR, 'Unexpected server error.');
      }
    }
    if (response.headersSent) {
      return;
    }
    for (const [header, value] of Object.entries(apiError.headers)) {
      response.set(header, value);
    }
    response.status(apiError.httpStatus).json(apiError.toBody());
  };
}
