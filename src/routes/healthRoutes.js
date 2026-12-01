/**
 * GET /health — WITHOUT an API key (for monitoring and a quick "is it running?").
 */
import express from 'express';

export function createHealthRouter({ database, dispatcher, startedAtMs, now = Date.now }) {
  const router = express.Router();

  router.get('/health', (request, response) => {
    const deliveryCounts = dispatcher.countByStatus();
    response.json({
      status: 'ok',
      uptime: Math.round((now() - startedAtMs) / 1000),
      pendingDeliveries: deliveryCounts.PENDING + deliveryCounts.RETRYING,
      failedDeliveries: deliveryCounts.FAILED,
      players: database.players.size,
      matches: database.matches.size,
      subscriptions: database.subscriptions.size,
    });
  });

  return router;
}
