/**
 * POS Event Handler
 *
 * Subscribes to 'order.confirmed' events from RabbitMQ and triggers
 * POS order push when both the global feature flag and store-level
 * toggle are enabled.
 *
 * Gated by:
 * 1. POS_INTEGRATION_ENABLED env var (global kill switch)
 * 2. store_pos_config.enabled (per-store toggle)
 */

import { eventBus } from '../events/eventBus';
import { pushOrderToPos, getStorePosConfig } from './posService';
import orderService from '../services/orderService';
import logger from '../utils/logger';

interface OrderConfirmedEvent {
  orderId: string;
  storeId: string;
  customerId?: string;
  total?: number;
}

export async function initPosEventHandler(): Promise<void> {
  const posEnabled = process.env.POS_INTEGRATION_ENABLED === 'true';
  if (!posEnabled) {
    logger.info('POS integration disabled - not subscribing to order events');
    return;
  }

  await eventBus.subscribe('order.confirmed', async (message: unknown) => {
    const data = message as OrderConfirmedEvent;
    const { orderId, storeId } = data;

    if (!orderId || !storeId) {
      logger.warn('order.confirmed event missing orderId or storeId', { data });
      return;
    }

    try {
      // Check store has POS config and is enabled
      const posConfig = await getStorePosConfig(storeId);
      if (!posConfig) {
        logger.info('Store has no POS config, skipping POS push', { orderId, storeId });
        return;
      }

      if (!posConfig.enabled) {
        logger.info('Store POS integration disabled, skipping POS push', { orderId, storeId });
        return;
      }

      // Fetch the full order
      const order = await orderService.getOrderById(orderId);
      if (!order) {
        logger.warn('Order not found for POS push', { orderId, storeId });
        return;
      }

      // Push order to POS
      await pushOrderToPos(order as never, storeId);
    } catch (error) {
      const err = error as Error;
      // Log error but don't crash the subscriber
      logger.error('Failed to push order to POS', {
        orderId,
        storeId,
        error: err.message,
        stack: err.stack,
      });
    }
  });

  logger.info('POS event handler initialized - subscribed to order.confirmed');
}
