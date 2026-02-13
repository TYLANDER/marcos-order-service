/**
 * Marketplace Webhook Controller
 *
 * Generic webhook handler for all marketplace providers (DoorDash, UberEats,
 * Grubhub, Google). Follows the same pattern as stripeWebhookController.ts:
 *
 * 1. Extract provider from URL param
 * 2. Check feature flag FEATURE_MARKETPLACE_ORDERS
 * 3. Look up adapter from registry
 * 4. Verify webhook signature (HMAC-SHA256)
 * 5. Check idempotency (Redis-backed, 24hr TTL)
 * 6. Normalize order via adapter
 * 7. Call orderService.createOrder() with source: 'third_party'
 * 8. ACK 200 immediately
 * 9. Publish event: marketplace.order.received
 */

import { Request, Response } from "express";
import type { MarketplaceProvider } from "../types/shared";
import {
  getMarketplaceAdapter,
  getWebhookSecret,
} from "../adapters/marketplace";
import orderService from "../services/orderService";
import { eventBus } from "../events/eventBus";
import logger from "../utils/logger";
import { getRedis } from "../utils/redis";
/**
 * Simple feature flag check via environment variables.
 * In production, replace with your feature flag service (LaunchDarkly, etc.).
 */
function isFeatureEnabled(flag: string): boolean {
  return process.env[flag] === "true";
}

// Idempotency TTL: 24 hours (same as Stripe webhook pattern)
const IDEMPOTENCY_TTL = 86400;

// Signature header names per provider
const SIGNATURE_HEADERS: Record<MarketplaceProvider, string> = {
  doordash: "x-doordash-signature",
  ubereats: "x-uber-signature",
  grubhub: "x-grubhub-signature",
  google: "x-google-signature",
};

/**
 * Check if a marketplace webhook has already been processed (idempotency).
 */
async function isWebhookProcessed(
  provider: string,
  externalOrderId: string,
): Promise<boolean> {
  try {
    const redis = getRedis();
    const key = `marketplace:webhook:processed:${provider}:${externalOrderId}`;
    const exists = await redis.exists(key);
    return exists === 1;
  } catch {
    logger.warn(
      "Redis not available - cannot check marketplace webhook idempotency",
    );
    return false;
  }
}

/**
 * Mark a marketplace webhook as processed.
 */
async function markWebhookProcessed(
  provider: string,
  externalOrderId: string,
): Promise<void> {
  try {
    const redis = getRedis();
    const key = `marketplace:webhook:processed:${provider}:${externalOrderId}`;
    await redis.setEx(key, IDEMPOTENCY_TTL, new Date().toISOString());
  } catch {
    logger.warn(
      "Redis not available - cannot mark marketplace webhook as processed",
    );
  }
}

const marketplaceWebhookController = {
  /**
   * Handle incoming marketplace order webhook.
   * Route: POST /webhooks/marketplace/:provider
   */
  async handleOrderWebhook(req: Request, res: Response): Promise<void> {
    const provider = req.params.provider as MarketplaceProvider;

    // ============================================
    // STEP 1: Check feature flag
    // ============================================
    const flagEnabled = await isFeatureEnabled("FEATURE_MARKETPLACE_ORDERS");
    if (!flagEnabled) {
      logger.info("Marketplace orders disabled via feature flag", { provider });
      res
        .status(503)
        .json({ error: "Marketplace order aggregation is currently disabled" });
      return;
    }

    // ============================================
    // STEP 2: Look up adapter
    // ============================================
    const adapter = getMarketplaceAdapter(provider);
    if (!adapter) {
      logger.warn("Unknown marketplace provider", { provider });
      res
        .status(400)
        .json({ error: `Unknown marketplace provider: ${provider}` });
      return;
    }

    // ============================================
    // STEP 3: Verify webhook signature
    // ============================================
    const secret = getWebhookSecret(provider);
    const signatureHeader = SIGNATURE_HEADERS[provider];
    const signature = req.headers[signatureHeader] as string;

    if (!signature) {
      logger.warn("Missing marketplace webhook signature", {
        provider,
        header: signatureHeader,
      });
      res.status(401).json({ error: "Missing webhook signature" });
      return;
    }

    if (secret) {
      try {
        const isValid = adapter.verifySignature(req.body, signature, secret);
        if (!isValid) {
          logger.warn("Invalid marketplace webhook signature", { provider });
          res.status(401).json({ error: "Invalid webhook signature" });
          return;
        }
      } catch (err) {
        const error = err as Error;
        logger.error("Signature verification error", {
          provider,
          error: error.message,
        });
        res.status(401).json({ error: "Signature verification failed" });
        return;
      }
    } else {
      const env = process.env.NODE_ENV || "development";
      if (env === "staging" || env === "production") {
        logger.error(
          "Marketplace webhook secret not configured in non-dev environment",
          {
            provider,
          },
        );
        res
          .status(500)
          .json({ error: "Webhook signature verification not configured" });
        return;
      }
      logger.warn(
        "Marketplace webhook secret not set - skipping verification (dev only)",
        {
          provider,
        },
      );
    }

    // ============================================
    // STEP 4: Parse payload and check idempotency
    // ============================================
    let payload: unknown;
    try {
      payload = JSON.parse(req.body.toString());
    } catch (err) {
      const error = err as Error;
      logger.error("Failed to parse marketplace webhook payload", {
        provider,
        error: error.message,
      });
      res.status(400).json({ error: "Invalid JSON payload" });
      return;
    }

    // Normalize order to get the external order ID for idempotency check
    let normalizedOrder;
    try {
      // Use the external store ID from payload to look up internal storeId
      // For now, use a simple mapping or pass through
      const storeId = await resolveStoreId(provider, payload);
      normalizedOrder = adapter.normalizeOrder(payload, storeId);
    } catch (err) {
      const error = err as Error;
      logger.error("Failed to normalize marketplace order", {
        provider,
        error: error.message,
      });
      res
        .status(400)
        .json({ error: `Order normalization failed: ${error.message}` });
      return;
    }

    const externalOrderId = normalizedOrder.marketplaceMetadata.externalOrderId;

    if (await isWebhookProcessed(provider, externalOrderId)) {
      logger.info("Duplicate marketplace webhook, skipping", {
        provider,
        externalOrderId,
      });
      res.status(200).json({ received: true, duplicate: true });
      return;
    }

    // ============================================
    // STEP 5: Create internal order
    // ============================================
    try {
      const order = await orderService.createOrder({
        storeId: normalizedOrder.storeId,
        orderType: normalizedOrder.orderType,
        items: normalizedOrder.items.map((item) => ({
          menuItemId: item.menuItemId,
          name: item.name,
          quantity: item.quantity,
          unitPrice: item.unitPrice / 100, // Convert cents to dollars for orderService
          customizations: item.customizations,
          specialInstructions: item.specialInstructions,
        })),
        deliveryFee: normalizedOrder.deliveryFee / 100,
        tipAmount: normalizedOrder.tipAmount / 100,
        specialInstructions: normalizedOrder.specialInstructions,
        source: "third_party",
        marketplaceOrderId: externalOrderId,
        marketplaceProvider: provider,
        deliveryInfo: normalizedOrder.deliveryAddress
          ? {
              street1: normalizedOrder.deliveryAddress.street1,
              street2: normalizedOrder.deliveryAddress.street2,
              city: normalizedOrder.deliveryAddress.city,
              state: normalizedOrder.deliveryAddress.state,
              zipCode: normalizedOrder.deliveryAddress.zipCode,
              latitude: normalizedOrder.deliveryAddress.latitude,
              longitude: normalizedOrder.deliveryAddress.longitude,
              contactName: normalizedOrder.customer.name,
              contactPhone: normalizedOrder.customer.phone,
              instructions: normalizedOrder.deliveryInstructions,
            }
          : undefined,
      });

      // Mark webhook as processed (idempotency)
      await markWebhookProcessed(provider, externalOrderId);

      // Publish event for downstream consumers
      await eventBus.publish("marketplace.order.received", {
        orderId: order.id,
        provider,
        externalOrderId,
        storeId: normalizedOrder.storeId,
        timestamp: new Date().toISOString(),
      });

      logger.info("Marketplace order created successfully", {
        orderId: order.id,
        provider,
        externalOrderId,
        storeId: normalizedOrder.storeId,
      });

      res.status(200).json({ received: true, orderId: order.id });
    } catch (err) {
      const error = err as Error;
      logger.error("Failed to create marketplace order", {
        provider,
        externalOrderId,
        error: error.message,
        stack: error.stack,
      });

      // Still return 200 to prevent marketplace from retrying indefinitely
      // Error is logged for investigation
      res
        .status(200)
        .json({ received: true, error: "Processing error logged" });
    }
  },

  /**
   * Handle marketplace order cancellation webhook.
   * Route: POST /webhooks/marketplace/:provider/cancel
   */
  async handleCancellationWebhook(req: Request, res: Response): Promise<void> {
    const provider = req.params.provider as MarketplaceProvider;

    // Feature flag check
    const flagEnabled = await isFeatureEnabled("FEATURE_MARKETPLACE_ORDERS");
    if (!flagEnabled) {
      res
        .status(503)
        .json({ error: "Marketplace order aggregation is currently disabled" });
      return;
    }

    // Verify signature (same as order webhook)
    const adapter = getMarketplaceAdapter(provider);
    if (!adapter) {
      res
        .status(400)
        .json({ error: `Unknown marketplace provider: ${provider}` });
      return;
    }

    const secret = getWebhookSecret(provider);
    const signatureHeader = SIGNATURE_HEADERS[provider];
    const signature = req.headers[signatureHeader] as string;

    if (secret && signature) {
      try {
        const isValid = adapter.verifySignature(req.body, signature, secret);
        if (!isValid) {
          res.status(401).json({ error: "Invalid webhook signature" });
          return;
        }
      } catch {
        res.status(401).json({ error: "Signature verification failed" });
        return;
      }
    }

    // Parse payload
    let payload: {
      order_id?: string;
      external_order_id?: string;
      reason?: string;
    };
    try {
      payload = JSON.parse(req.body.toString());
    } catch {
      res.status(400).json({ error: "Invalid JSON payload" });
      return;
    }

    const externalOrderId = payload.order_id || payload.external_order_id;
    if (!externalOrderId) {
      res
        .status(400)
        .json({ error: "Missing order_id in cancellation payload" });
      return;
    }

    try {
      // Find the internal order by marketplace order ID
      const order = await orderService.getOrderByMarketplaceId(
        provider,
        externalOrderId,
      );
      if (!order) {
        logger.warn("Marketplace cancellation for unknown order", {
          provider,
          externalOrderId,
        });
        res.status(200).json({ received: true, error: "Order not found" });
        return;
      }

      // Cancel the order
      await orderService.cancelOrder(
        order.id,
        `Cancelled by ${provider}: ${payload.reason || "No reason provided"}`,
      );

      await eventBus.publish("marketplace.order.cancelled", {
        orderId: order.id,
        provider,
        externalOrderId,
        reason: payload.reason,
        timestamp: new Date().toISOString(),
      });

      logger.info("Marketplace order cancelled", {
        orderId: order.id,
        provider,
        externalOrderId,
      });
      res.status(200).json({ received: true });
    } catch (err) {
      const error = err as Error;
      logger.error("Failed to process marketplace cancellation", {
        provider,
        externalOrderId,
        error: error.message,
      });
      res
        .status(200)
        .json({ received: true, error: "Processing error logged" });
    }
  },
};

/**
 * Resolve internal store ID from marketplace provider and payload.
 * For now, extracts the store_id/restaurant_id from the payload.
 * TODO: Add store mapping table for marketplace store IDs → internal store IDs.
 */
async function resolveStoreId(
  provider: MarketplaceProvider,
  payload: unknown,
): Promise<string> {
  const data = payload as Record<string, unknown>;

  // Try common field names across providers
  const externalStoreId =
    (data.store_id as string) ||
    (data.restaurant_id as string) ||
    (data.merchant_id as string) ||
    (data.store as Record<string, string>)?.id;

  if (!externalStoreId) {
    throw new Error(`No store ID found in ${provider} webhook payload`);
  }

  // TODO: Look up internal store ID from a marketplace_store_mappings table
  // For now, assume the external store ID maps directly to our internal store ID
  return externalStoreId;
}

export default marketplaceWebhookController;
