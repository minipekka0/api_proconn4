/**
 * GET /players/{playerId}/rating   contract with the game server: 200 or 404 PLAYER_NOT_FOUND
 * GET /players/{playerId}          profile with statistics
 * GET /players/{playerId}/matches  match history, newest first, ?page&limit&result=WIN|LOSS|DRAW
 */
import express from 'express';
import { validatePlayerId, parseMatchHistoryQuery } from '../middleware/validation.js';

export function createPlayerRouter({ playerService }) {
  const router = express.Router();

  router.get('/players/:playerId/rating', (request, response) => {
    response.json(playerService.getRating(validatePlayerId(request.params.playerId)));
  });

  router.get('/players/:playerId/matches', (request, response) => {
    const playerId = validatePlayerId(request.params.playerId);
    response.json(playerService.getMatchHistory(playerId, parseMatchHistoryQuery(request.query)));
  });

  router.get('/players/:playerId', (request, response) => {
    response.json(playerService.getProfile(validatePlayerId(request.params.playerId)));
  });

  return router;
}
