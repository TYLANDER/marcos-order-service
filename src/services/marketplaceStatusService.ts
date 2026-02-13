/**
 * Marketplace Status Sync Service
 *
 * Listens to internal order status changes and pushes updates back to
 * the originating marketplace via their callback APIs.
 *
 * Status mapping: Internal → Marketplace-specific status strings.
 * Only syncs orders that have a marketplace_provider set.
 */

import axios from 'axios';
import { MARKETPLACE_STATUS_MAPS, type MarketplaceProvider } from '../types/shared';
import { eventBus } from '../events/eventBus';
import logger from '../utils/logger';
import { query } from '../db/connection';

interface OrderStatusChangedEvent {
  orderId: string;
  storeId: string;
  previousStatus: string;
  newStatus: string;
  timestamp: string;
}

interface MarketplaceOrderInfo {
  marketplace_provider: string;
  marketplace_order_id: string;
  callback_url?: string;
}

/**
 * Initialize the marketplace status sync service.
 * Subscribes to order.status.changed events on the event bus.
 */
export async function initMarketplaceStatusSync(): Promise<void> {
  try {
    await eventBus.subscribe('order.status.changed', async (data: unknown) => {
      const event = data as OrderStatusChangedEvent;
      await syncStatusToMarketplace(event);
    });
    logger.info('Marketplace status sync service initialized');
  } catch {
    // Event bus may not be connected - log but don't fail
    logger.info('Marketplace status sync: event bus not available, will use local events');
  }
}

/**
 * Sync an order status change to the marketplace if applicable.
 */
async function syncStatusToMarketplace(event: OrderStatusChangedEvent): Promise<void> {
  try {
    // Look up marketplace info for this order
    const marketplaceInfo = await getMarketplaceInfo(event.orderId);
    if (!marketplaceInfo) {
      // Not a marketplace order - nothing to sync
      return;
    }

    const { marketplace_provider, marketplace_order_id } = marketplaceInfo;
    const provider = marketplace_provider as MarketplaceProvider;

    // Get the marketplace-specific status string
    const statusMap = MARKETPLACE_STATUS_MAPS[provider];
    if (!statusMap) {
      logger.warn('No status map for marketplace provider', { provider });
      return;
    }

    const marketplaceStatus = statusMap[event.newStatus];
    if (!marketplaceStatus) {
      logger.debug('No marketplace status mapping for internal status', {
        provider,
        internalStatus: event.newStatus,
      });
      return;
    }

    // Determine callback URL
    const callbackUrl = marketplaceInfo.callback_url || getDefaultCallbackUrl(provider);
    if (!callbackUrl) {
      logger.debug('No callback URL for marketplace status sync', {
        provider,
        orderId: event.orderId,
      });
      return;
    }

    // Push status update to marketplace
    await pushStatusUpdate(provider, callbackUrl, {
      order_id: marketplace_order_id,
      status: marketplaceStatus,
      timestamp: event.timestamp,
    });

    logger.info('Marketplace status synced', {
      orderId: event.orderId,
      provider,
      externalOrderId: marketplace_order_id,
      internalStatus: event.newStatus,
      marketplaceStatus,
    });
  } catch (err) {
    const error = err as Error;
    logger.error('Failed to sync status to marketplace', {
      orderId: event.orderId,
      error: error.message,
    });
  }
}

/**
 * Fetch marketplace metadata for an order from the database.
 */
async function getMarketplaceInfo(orderId: string): Promise<MarketplaceOrderInfo | null> {
  try {
    const result = await query<MarketplaceOrderInfo>(
      `SELECT marketplace_provider, marketplace_order_id
       FROM ordering.orders
       WHERE id = $1 AND marketplace_provider IS NOT NULL`,
      [orderId]
    );
    return result.rows[0] || null;
  } catch {
    return null;
  }
}

/**
 * Get the default API callback URL for a marketplace provider.
 * Used when no per-order callback URL was provided.
 */
function getDefaultCallbackUrl(provider: MarketplaceProvider): string | undefined {
  const urlMap: Record<MarketplaceProvider, string | undefined> = {
    doordash: process.env.DOORDASH_STATUS_CALLBACK_URL,
    ubereats: process.env.UBEREATS_STATUS_CALLBACK_URL,
    grubhub: process.env.GRUBHUB_STATUS_CALLBACK_URL,
    google: process.env.GOOGLE_STATUS_CALLBACK_URL,
  };
  return urlMap[provider];
}

/**
 * Push a status update to a marketplace provider's API.
 */
async function pushStatusUpdate(
  provider: MarketplaceProvider,
  callbackUrl: string,
  payload: { order_id: string; status: string; timestamp: string }
): Promise<void> {
  const apiKeyMap: Record<MarketplaceProvider, string | undefined> = {
    doordash: process.env.DOORDASH_API_KEY,
    ubereats: process.env.UBEREATS_API_KEY,
    grubhub: process.env.GRUBHUB_API_KEY,
    google: process.env.GOOGLE_API_KEY,
  };

  const apiKey = apiKeyMap[provider];

  await axios.post(callbackUrl, payload, {
    timeout: 10000,
    headers: {
      'Content-Type': 'application/json',
      ...(apiKey && { Authorization: `Bearer ${apiKey}` }),
    },
  });
}
