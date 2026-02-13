/**
 * POS Webhook Controller
 *
 * Handles incoming webhooks from POS systems (Square, etc.) for order status updates.
 * Follows the same pattern as stripeWebhookController.ts:
 * 1. Verify webhook signature (HMAC-SHA256)
 * 2. Check idempotency via Redis
 * 3. Map POS status to our OrderStatus
 * 4. Update order + publish event
 * 5. Return 200 even on processing errors
 */

import { Request, Response } from 'express';
import crypto from 'crypto';
import { PosProvider } from '../types/shared';
import { getAdapter } from './posAdapterFactory';
import { PosProviderNotSupportedError } from './types';
import { eventBus } from '../events/eventBus';
import logger from '../utils/logger';
import { getRedis } from '../utils/redis';
import orderService from '../services/orderService';

// Idempotency TTL: 24 hours (matches Stripe webhook pattern)
const EVENT_IDEMPOTENCY_TTL = 86400;

/**
 * Verify Square webhook HMAC-SHA256 signature.
 * Square computes: HMAC-SHA256(notification_url + raw_body, webhook_signature_key)
 */
function verifySquareSignature(
  rawBody: Buffer,
  signature: string,
  signatureKey: string,
  notificationUrl: string
): boolean {
  const payload = notificationUrl + rawBody.toString('utf8');
  const expectedSignature = crypto
    .createHmac('sha256', signatureKey)
    .update(payload)
    .digest('base64');

  // Constant-time comparison to prevent timing attacks
  try {
    const sigBuffer = Buffer.from(signature, 'base64');
    const expectedBuffer = Buffer.from(expectedSignature, 'base64');
    if (sigBuffer.length !== expectedBuffer.length) return false;
    return crypto.timingSafeEqual(sigBuffer, expectedBuffer);
  } catch {
    return false;
  }
}

/**
 * Check if a webhook event has already been processed (idempotency).
 */
async function isEventProcessed(eventId: string): Promise<boolean> {
  try {
    const redis = getRedis();
    const key = `pos:webhook:processed:${eventId}`;
    const exists = await redis.exists(key);
    return exists === 1;
  } catch {
    logger.warn('Redis not available - cannot check POS webhook idempotency');
    return false;
  }
}

/**
 * Mark a webhook event as processed.
 */
async function markEventProcessed(eventId: string): Promise<void> {
  try {
    const redis = getRedis();
    const key = `pos:webhook:processed:${eventId}`;
    await redis.setEx(key, EVENT_IDEMPOTENCY_TTL, new Date().toISOString());
  } catch {
    logger.warn('Redis not available - cannot mark POS webhook as processed');
  }
}

const posWebhookController = {
  /**
   * Main webhook handler for POS status callbacks.
   * Route: POST /api/v1/pos/webhooks/:provider
   * IMPORTANT: Must use raw body for signature verification.
   */
  async handleWebhook(req: Request, res: Response): Promise<void> {
    const provider = req.params.provider as PosProvider;

    // Validate provider is supported
    try {
      getAdapter(provider);
    } catch (err) {
      if (err instanceof PosProviderNotSupportedError) {
        logger.warn('Webhook received for unsupported POS provider', { provider });
        res.status(400).json({ error: `Unsupported POS provider: ${provider}` });
        return;
      }
      throw err;
    }

    // ============================================
    // STEP 1: Verify webhook signature
    // ============================================
    if (provider === 'square') {
      const signature = req.headers['x-square-hmacsha256-signature'] as string;
      const signatureKey = process.env.POS_SQUARE_WEBHOOK_SIGNATURE_KEY;
      const notificationUrl = process.env.POS_SQUARE_WEBHOOK_URL || '';

      if (signatureKey) {
        if (!signature) {
          logger.warn('Square webhook missing signature header');
          res.status(400).json({ error: 'Missing webhook signature' });
          return;
        }

        const rawBody = typeof req.body === 'string' ? Buffer.from(req.body) : req.body;
        if (!verifySquareSignature(rawBody, signature, signatureKey, notificationUrl)) {
          logger.warn('Square webhook signature verification failed');
          res.status(401).json({ error: 'Invalid webhook signature' });
          return;
        }
      } else {
        const env = process.env.NODE_ENV || 'development';
        if (env === 'staging' || env === 'production') {
          logger.error('POS_SQUARE_WEBHOOK_SIGNATURE_KEY not set in non-dev environment');
          res.status(500).json({ error: 'Webhook signature verification not configured' });
          return;
        }
        logger.warn('POS_SQUARE_WEBHOOK_SIGNATURE_KEY not set - skipping verification (dev only)');
      }
    }

    // Parse the raw body if it's a Buffer
    let payload: Record<string, unknown>;
    try {
      const body = typeof req.body === 'string' ? req.body : req.body.toString('utf8');
      payload = JSON.parse(body);
    } catch {
      logger.warn('Failed to parse POS webhook payload');
      res.status(400).json({ error: 'Invalid JSON payload' });
      return;
    }

    // ============================================
    // STEP 2: Check idempotency
    // ============================================
    const eventId = (payload.event_id as string) || (payload.id as string);

    if (!eventId) {
      logger.warn('POS webhook missing event ID');
      // Still return 200 to prevent retries
      res.status(200).json({ received: true, error: 'Missing event ID' });
      return;
    }

    if (await isEventProcessed(eventId)) {
      logger.info('POS webhook event already processed, skipping', { eventId, provider });
      res.status(200).json({ received: true, duplicate: true });
      return;
    }

    logger.info(`Processing POS webhook: ${provider}`, {
      eventId,
      type: payload.type,
      provider,
    });

    // ============================================
    // STEP 3: Process the webhook
    // ============================================
    try {
      const adapter = getAdapter(provider);
      const statusUpdate = await adapter.handleCallback(payload);

      if (!statusUpdate) {
        logger.info('POS webhook did not produce a status update', { eventId, provider });
        await markEventProcessed(eventId);
        res.status(200).json({ received: true, processed: false });
        return;
      }

      // Find our order by POS order ID
      const order = await orderService.getOrderByPosOrderId(statusUpdate.posOrderId);

      if (!order) {
        logger.warn('POS webhook: order not found for POS order ID', {
          posOrderId: statusUpdate.posOrderId,
          provider,
        });
        await markEventProcessed(eventId);
        res.status(200).json({ received: true, error: 'Order not found' });
        return;
      }

      // Update order status
      await orderService.updateOrderStatus(order.id, statusUpdate.status, {
        posStatus: statusUpdate.status,
        posStatusUpdatedAt: statusUpdate.timestamp,
      });

      // Publish event
      await eventBus.publish('pos.status.updated', {
        orderId: order.id,
        posOrderId: statusUpdate.posOrderId,
        posProvider: provider,
        status: statusUpdate.status,
        timestamp: statusUpdate.timestamp,
        metadata: statusUpdate.metadata,
      });

      // Mark as processed
      await markEventProcessed(eventId);

      logger.info('POS webhook processed successfully', {
        eventId,
        orderId: order.id,
        posOrderId: statusUpdate.posOrderId,
        status: statusUpdate.status,
      });

      res.status(200).json({ received: true, eventId });
    } catch (error) {
      const err = error as Error;
      logger.error(`Error processing POS webhook ${provider}:`, {
        eventId,
        error: err.message,
        stack: err.stack,
      });

      // Return 200 to prevent POS from retrying indefinitely
      // The error is logged for manual investigation
      res.status(200).json({ received: true, error: 'Processing error logged', eventId });
    }
  },
};

export default posWebhookController;
