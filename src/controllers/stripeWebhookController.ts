/**
 * Stripe Webhook Controller
 *
 * Handles asynchronous payment confirmations from Stripe.
 * This is the source of truth for payment status - NOT the API response.
 *
 * STRIPE BEST PRACTICES (December 2025):
 * 1. Verify webhook signatures to ensure authenticity
 * 2. Return 200 quickly to prevent retries
 * 3. Handle events idempotently (track processed event IDs)
 * 4. Process events asynchronously when possible
 * 5. Log all events for debugging and audit
 *
 * PAYMENT FLOW:
 * 1. Client requests PaymentIntent from backend
 * 2. Backend creates PaymentIntent, returns client_secret
 * 3. Client presents PaymentSheet, user confirms payment
 * 4. Stripe sends webhook when payment succeeds/fails (this file handles it)
 * 5. Backend updates order status based on webhook (source of truth)
 */

import { Request, Response } from 'express';
import Stripe from 'stripe';
import orderService from '../services/orderService';
import { eventBus } from '../events/eventBus';
import logger from '../utils/logger';
import { getRedis } from '../utils/redis';

let _stripe: Stripe | null = null;

function getStripe(): Stripe {
  if (!_stripe) {
    const key = process.env.STRIPE_SECRET_KEY;
    if (!key) {
      throw new Error('STRIPE_SECRET_KEY is not configured. Webhook processing is unavailable.');
    }
    _stripe = new Stripe(key);
  }
  return _stripe;
}
const endpointSecret = process.env.STRIPE_WEBHOOK_SECRET;

// Event processing TTL (24 hours) - how long to remember processed events
const EVENT_IDEMPOTENCY_TTL = 86400;

/**
 * Check if a webhook event has already been processed (idempotency)
 * Stripe recommends storing processed event IDs to prevent duplicate handling
 */
async function isEventProcessed(eventId: string): Promise<boolean> {
  const redis = getRedis();
  if (!redis) {
    logger.warn('Redis not available - cannot check event idempotency');
    return false;
  }

  const key = `stripe:webhook:processed:${eventId}`;
  const exists = await redis.exists(key);
  return exists === 1;
}

/**
 * Mark a webhook event as processed
 */
async function markEventProcessed(eventId: string): Promise<void> {
  const redis = getRedis();
  if (!redis) return;

  const key = `stripe:webhook:processed:${eventId}`;
  await redis.setEx(key, EVENT_IDEMPOTENCY_TTL, new Date().toISOString());
}

const stripeWebhookController = {
  /**
   * Main webhook handler - receives all Stripe events
   * IMPORTANT: This must use raw body for signature verification
   */
  async handleWebhook(req: Request, res: Response): Promise<void> {
    const sig = req.headers['stripe-signature'] as string;
    let event: Stripe.Event;

    // ============================================
    // STEP 1: Verify webhook signature
    // ============================================
    try {
      if (endpointSecret) {
        event = getStripe().webhooks.constructEvent(req.body, sig, endpointSecret);
      } else {
        const env = process.env.NODE_ENV || 'development';
        if (env === 'staging' || env === 'production') {
          logger.error('STRIPE_WEBHOOK_SECRET not set in non-dev environment - rejecting webhook');
          res.status(500).json({ error: 'Webhook signature verification not configured' });
          return;
        }
        // For development/testing without signature verification
        logger.warn('STRIPE_WEBHOOK_SECRET not set - skipping signature verification (dev only)');
        event = JSON.parse(req.body.toString()) as Stripe.Event;
      }
    } catch (err) {
      const error = err as Error;
      logger.error('Webhook signature verification failed:', error.message);
      res.status(400).send(`Webhook Error: ${error.message}`);
      return;
    }

    // ============================================
    // STEP 2: Check idempotency (prevent duplicate processing)
    // ============================================
    const eventId = event.id;

    if (await isEventProcessed(eventId)) {
      logger.info(`Webhook event already processed, skipping`, {
        eventId,
        type: event.type,
      });
      // Return 200 to acknowledge - Stripe will stop retrying
      res.status(200).json({ received: true, duplicate: true });
      return;
    }

    // Log the event for debugging and audit
    logger.info(`Processing Stripe webhook: ${event.type}`, {
      eventId,
      type: event.type,
      livemode: event.livemode,
      created: new Date(event.created * 1000).toISOString(),
    });

    // ============================================
    // STEP 3: Return 200 quickly, then process
    // ============================================
    // Best practice: Acknowledge receipt immediately
    // Note: In production, consider using a queue for async processing

    try {
      switch (event.type) {
        case 'payment_intent.succeeded':
          await handlePaymentSuccess(event.data.object as Stripe.PaymentIntent);
          break;

        case 'payment_intent.payment_failed':
          await handlePaymentFailure(event.data.object as Stripe.PaymentIntent);
          break;

        case 'payment_intent.canceled':
          await handlePaymentCanceled(event.data.object as Stripe.PaymentIntent);
          break;

        case 'payment_intent.requires_action':
          await handleRequiresAction(event.data.object as Stripe.PaymentIntent);
          break;

        case 'charge.refunded':
          await handleRefund(event.data.object as Stripe.Charge);
          break;

        default:
          logger.info(`Unhandled event type: ${event.type}`, { eventId });
      }

      // Mark event as processed (idempotency)
      await markEventProcessed(eventId);

      // Return 200 to acknowledge receipt
      res.status(200).json({ received: true, eventId });
    } catch (error) {
      const err = error as Error;
      logger.error(`Error processing webhook ${event.type}:`, {
        eventId,
        error: err.message,
        stack: err.stack,
      });

      // Still return 200 to prevent Stripe from retrying indefinitely
      // The error is logged for manual investigation
      // Consider adding to a dead-letter queue for retry
      res.status(200).json({ received: true, error: 'Processing error logged', eventId });
    }
  },
};

/**
 * Handle successful payment
 * This confirms the order and triggers fulfillment
 */
async function handlePaymentSuccess(paymentIntent: Stripe.PaymentIntent): Promise<void> {
  const { id: paymentIntentId, metadata, amount, currency } = paymentIntent;
  const orderId = metadata?.orderId;

  if (!orderId) {
    logger.warn('Payment succeeded but no orderId in metadata', { paymentIntentId });
    return;
  }

  logger.info('Payment succeeded', { orderId, paymentIntentId, amount });

  try {
    // Update order status to confirmed
    const order = await orderService.updateOrderStatus(orderId, 'confirmed', {
      paymentIntentId,
      paymentStatus: 'paid',
      paidAmount: amount / 100, // Stripe uses cents
      paidAt: new Date().toISOString(),
    });

    // Store payment confirmation in order record
    await orderService.recordPayment(orderId, {
      paymentIntentId,
      amount: amount / 100,
      currency: currency || 'usd',
      status: 'succeeded',
      method: paymentIntent.payment_method_types?.[0] || 'card',
    });

    // Update Redis cache
    const redis = getRedis();
    if (redis) {
      await redis.setEx(`order:${orderId}`, 3600, JSON.stringify(order));
    }

    // Publish event for order management system
    await eventBus.publish('payment.succeeded', {
      orderId,
      paymentIntentId,
      amount: amount / 100,
      currency,
      timestamp: new Date().toISOString(),
    });

    // Also publish order confirmed event
    await eventBus.publish('order.confirmed', {
      orderId,
      storeId: order.store_id,
      customerId: order.customer_id,
      total: order.total_amount,
      timestamp: new Date().toISOString(),
    });

    logger.info('Order confirmed after payment', { orderId });
  } catch (error) {
    const err = error as Error;
    logger.error('Failed to process payment success:', { orderId, error: err.message });
    throw error;
  }
}

/**
 * Handle failed payment
 * This marks the order as payment_failed and notifies the customer
 */
async function handlePaymentFailure(paymentIntent: Stripe.PaymentIntent): Promise<void> {
  const { id: paymentIntentId, metadata, last_payment_error } = paymentIntent;
  const orderId = metadata?.orderId;

  if (!orderId) {
    logger.warn('Payment failed but no orderId in metadata', { paymentIntentId });
    return;
  }

  const failureReason = last_payment_error?.message || 'Payment declined';

  logger.warn('Payment failed', { orderId, paymentIntentId, reason: failureReason });

  try {
    // Update order status
    await orderService.updateOrderStatus(orderId, 'payment_failed', {
      paymentIntentId,
      paymentStatus: 'failed',
      failureReason,
    });

    // Publish event
    await eventBus.publish('payment.failed', {
      orderId,
      paymentIntentId,
      reason: failureReason,
      timestamp: new Date().toISOString(),
    });

    // TODO: Send push notification to customer about payment failure
  } catch (error) {
    const err = error as Error;
    logger.error('Failed to process payment failure:', { orderId, error: err.message });
    throw error;
  }
}

/**
 * Handle canceled payment
 */
async function handlePaymentCanceled(paymentIntent: Stripe.PaymentIntent): Promise<void> {
  const { id: paymentIntentId, metadata } = paymentIntent;
  const orderId = metadata?.orderId;

  if (!orderId) {
    return;
  }

  logger.info('Payment canceled', { orderId, paymentIntentId });

  try {
    await orderService.updateOrderStatus(orderId, 'cancelled', {
      paymentIntentId,
      paymentStatus: 'cancelled',
      cancelledAt: new Date().toISOString(),
    });

    await eventBus.publish('payment.cancelled', {
      orderId,
      paymentIntentId,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    const err = error as Error;
    logger.error('Failed to process payment cancellation:', { orderId, error: err.message });
    throw error;
  }
}

/**
 * Handle payment requiring additional action (3D Secure, etc.)
 */
async function handleRequiresAction(paymentIntent: Stripe.PaymentIntent): Promise<void> {
  const { id: paymentIntentId, metadata, next_action } = paymentIntent;
  const orderId = metadata?.orderId;

  if (!orderId) {
    return;
  }

  logger.info('Payment requires action', { orderId, paymentIntentId, action: next_action?.type });

  // Update order to pending_authentication status
  await orderService.updateOrderStatus(orderId, 'pending_authentication', {
    paymentIntentId,
    paymentStatus: 'requires_action',
    actionType: next_action?.type,
  });

  await eventBus.publish('payment.requires_action', {
    orderId,
    paymentIntentId,
    actionType: next_action?.type,
    timestamp: new Date().toISOString(),
  });
}

/**
 * Handle refund
 */
async function handleRefund(charge: Stripe.Charge): Promise<void> {
  const paymentIntentId = charge.payment_intent as string;
  const { amount_refunded, refunds } = charge;

  // Find order by payment intent
  const order = await orderService.getOrderByPaymentIntent(paymentIntentId);

  if (!order) {
    logger.warn('Refund received but order not found', { paymentIntentId });
    return;
  }

  logger.info('Refund processed', { orderId: order.id, amount: amount_refunded / 100 });

  await orderService.recordRefund(order.id, {
    paymentIntentId,
    amount: amount_refunded / 100,
    refundId: refunds?.data?.[0]?.id,
  });

  await eventBus.publish('payment.refunded', {
    orderId: order.id,
    paymentIntentId,
    amount: amount_refunded / 100,
    timestamp: new Date().toISOString(),
  });
}

export default stripeWebhookController;
