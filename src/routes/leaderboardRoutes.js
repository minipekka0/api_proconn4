/**
 * GET /leaderboard?rank=GOLD&sort=rating|winrate|wins&page=1&limit=20
 * Every entry has its `position` in the whole leaderboard (also when filtered by rank).
 */
import express from 'express';
import { parseLeaderboardQuery } from '../middleware/validation.js';

export function createLeaderboardRouter({ playerService }) {
  const router = express.Router();

  router.get('/leaderboard', (request, response) => {
    response.json(playerService.getLeaderboard(parseLeaderboardQuery(request.query)));
  });

  return router;
}
