/**
 * Webhook Routes
 *
 * Routes for handling external webhooks (Stripe, etc.)
 *
 * IMPORTANT: Stripe webhooks require raw body for signature verification.
 * These routes are registered BEFORE body parsing middleware in index.js.
 */

import { Router, Request, Response } from 'express';
import stripeWebhookController from '../controllers/stripeWebhookController';

const router = Router();

// Stripe webhook endpoint
// POST /webhooks/stripe (mounted at /webhooks/stripe in index.ts)
router.post('/', stripeWebhookController.handleWebhook);

// Health check for webhook endpoint
router.get('/health', (_req: Request, res: Response) => {
  res.json({
    status: 'OK',
    service: 'webhooks',
    endpoints: {
      stripe: '/webhooks/stripe',
    },
  });
});

export default router;
