/**
 * Payment Routes
 *
 * Routes for Stripe payment processing.
 * These endpoints are called by iOS and web clients to create and manage payments.
 *
 * NOTE: Rate limiting is handled at the API Gateway level, not here.
 * This simplifies debugging and prevents double rate limiting.
 * See: services/api-gateway/src/middleware/rateLimiter.js
 */

import { Router, Request, Response } from 'express';
import paymentController from '../controllers/paymentController';
import { authenticate } from '../middleware/auth';

const router = Router();

// Create a PaymentIntent
// POST /api/payments/intent
router.post('/intent', paymentController.createPaymentIntent);

// Confirm a PaymentIntent (server-side)
// POST /api/payments/confirm
router.post('/confirm', paymentController.confirmPayment);

// Get PaymentIntent status
// GET /api/payments/status/:paymentIntentId
router.get('/status/:paymentIntentId', paymentController.getPaymentStatus);

// Attach payment method to customer
// POST /api/payments/methods/attach
router.post(
  '/methods/attach',
  authenticate({ required: false }), // Optional auth for guest checkout
  paymentController.attachPaymentMethod
);

// List customer's payment methods
// GET /api/payments/methods?customerId=xxx
router.get('/methods', authenticate({ required: false }), paymentController.listPaymentMethods);

// Create or retrieve a Stripe customer
// POST /api/payments/customers
router.post('/customers', paymentController.createCustomer);

// Health check for payment service
router.get('/health', (_req: Request, res: Response) => {
  const response: Record<string, unknown> = {
    status: 'OK',
    service: 'payments',
  };

  // Only expose config details in development
  if (process.env.NODE_ENV === 'development' || !process.env.NODE_ENV) {
    response.stripeConfigured = !!process.env.STRIPE_SECRET_KEY;
    response.endpoints = {
      createIntent: 'POST /api/payments/intent',
      confirm: 'POST /api/payments/confirm',
      status: 'GET /api/payments/status/:id',
      attachMethod: 'POST /api/payments/methods/attach',
      listMethods: 'GET /api/payments/methods',
      createCustomer: 'POST /api/payments/customers',
    };
  }

  res.json(response);
});

export default router;
