/**
 * POST /matches            record a finished match (contract with the game server)
 * GET  /matches/{matchId}  one stored match
 *
 * Webhooks caused by a match are sent only AFTER the answer (dispatcher.processSoon()),
 * so the game server never waits for them (it has a 2.5 s timeout).
 */
import express from 'express';
import { asyncHandler } from '../middleware/errorHandler.js';
import { validateMatchInput } from '../middleware/validation.js';
import { ApiError, ErrorCode } from '../errors.js';

export function createMatchRouter({ matchService, database, dispatcher, now = Date.now }) {
  const router = express.Router();

  router.post('/matches', asyncHandler(async (request, response) => {
    const matchInput = validateMatchInput(request.body, now());
    const { httpStatus, body } = await matchService.recordMatch(matchInput);
    response.status(httpStatus).json(body);
    dispatcher.processSoon();
  }));

  router.get('/matches/:matchId', (request, response) => {
    const match = database.matches.get(request.params.matchId);
    if (!match) {
      throw new ApiError(404, ErrorCode.NOT_FOUND, 'Unknown match.');
    }
    const { response: originalResponse, ...storedMatch } = match;
    response.json(storedMatch);
  });

  return router;
}
