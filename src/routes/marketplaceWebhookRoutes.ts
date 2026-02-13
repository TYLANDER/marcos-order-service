/**
 * Marketplace Webhook Routes
 *
 * Routes for handling incoming webhooks from third-party marketplaces.
 * These routes are registered BEFORE body parsing middleware (same as Stripe).
 *
 * Routes:
 *   POST /webhooks/marketplace/:provider       — New order from marketplace
 *   POST /webhooks/marketplace/:provider/cancel — Order cancellation from marketplace
 *   GET  /webhooks/marketplace/health           — Health check
 */

import { Router, Request, Response } from 'express';
import marketplaceWebhookController from '../controllers/marketplaceWebhookController';

const router = Router();

// New order webhook from marketplace
// POST /webhooks/marketplace/:provider (e.g., /webhooks/marketplace/doordash)
router.post('/:provider', marketplaceWebhookController.handleOrderWebhook);

// Cancellation webhook from marketplace
// POST /webhooks/marketplace/:provider/cancel
router.post('/:provider/cancel', marketplaceWebhookController.handleCancellationWebhook);

// Health check for marketplace webhook endpoints
router.get('/health', (_req: Request, res: Response) => {
  res.json({
    status: 'OK',
    service: 'marketplace-webhooks',
    endpoints: {
      doordash: '/webhooks/marketplace/doordash',
      ubereats: '/webhooks/marketplace/ubereats',
      grubhub: '/webhooks/marketplace/grubhub',
      google: '/webhooks/marketplace/google',
    },
  });
});

export default router;
