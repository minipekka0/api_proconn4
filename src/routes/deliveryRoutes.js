/**
 * GET  /webhooks/deliveries?status=FAILED&page=1&limit=20   history of webhook deliveries, newest first
 * POST /webhooks/deliveries/{deliveryId}/retry               send a FAILED delivery again (FAILED → PENDING)
 */
import express from 'express';
import { asyncHandler } from '../middleware/errorHandler.js';
import { parseDeliveriesQuery } from '../middleware/validation.js';

export function createDeliveryRouter({ dispatcher, database }) {
  const router = express.Router();

  router.get('/webhooks/deliveries', (request, response) => {
    response.json(dispatcher.listDeliveries(parseDeliveriesQuery(request.query)));
  });

  router.post('/webhooks/deliveries/:deliveryId/retry', asyncHandler(async (request, response) => {
    const delivery = dispatcher.retryDelivery(request.params.deliveryId);
    await database.save();
    const { body, ...deliveryWithoutBody } = delivery;
    response.status(202).json(deliveryWithoutBody);
    dispatcher.processSoon();
  }));

  return router;
}
