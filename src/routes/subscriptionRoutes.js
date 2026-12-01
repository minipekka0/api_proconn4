/**
 * POST   /subscriptions          register a webhook URL (verified with a signed test event); same URL → existing one
 * GET    /subscriptions          list (?page&limit)
 * DELETE /subscriptions/{id}     unsubscribe → 204
 */
import express from 'express';
import { asyncHandler } from '../middleware/errorHandler.js';
import { validateSubscriptionInput, parsePaginationOnly } from '../middleware/validation.js';

export function createSubscriptionRouter({ subscriptionService }) {
  const router = express.Router();

  router.post('/subscriptions', asyncHandler(async (request, response) => {
    const { httpStatus, body } = await subscriptionService.register(validateSubscriptionInput(request.body));
    response.status(httpStatus).json(body);
  }));

  router.get('/subscriptions', (request, response) => {
    response.json(subscriptionService.list(parsePaginationOnly(request.query)));
  });

  router.delete('/subscriptions/:subscriptionId', asyncHandler(async (request, response) => {
    await subscriptionService.remove(request.params.subscriptionId);
    response.status(204).end();
  }));

  return router;
}
