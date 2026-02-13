/**
 * POS Service - Core Orchestration
 *
 * Manages the push-to-POS flow: fetches store config, resolves the adapter,
 * calls pushOrder with retry/dead-letter logic, and persists results.
 *
 * Follows the same DB query patterns as orderService.ts (parameterized pg queries).
 */

import { PosOrderResult, StorePosConfig, PosMenuMapping } from '../types/shared';
import { query } from '../db/connection';
import { eventBus } from '../events/eventBus';
import logger from '../utils/logger';
import { getAdapter } from './posAdapterFactory';
import { PosError } from './types';

// ─────────────────────────────────────────────────────────────────
// DB row types (match migration schema)
// ─────────────────────────────────────────────────────────────────

interface StorePosConfigRow {
  id: string;
  store_id: string;
  provider: string;
  enabled: boolean;
  credentials: Record<string, string>;
  settings: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

interface OrderPosRow {
  pos_order_id: string | null;
  pos_provider: string | null;
  pos_status: string | null;
}

interface PosMenuMappingRow {
  marcos_sku: string;
  pos_item_id: string;
  pos_modifier_group_ids: Record<string, string> | null;
  pos_modifier_ids: Record<string, string> | null;
}

// Minimal order shape needed by pushOrderToPos (avoids importing full Order type
// which brings in fields the service doesn't need to know about).
interface PosOrderInput {
  id: string;
  orderNumber: string;
  storeId: string;
  status: string;
  items: Array<{
    id: string;
    menuItemId: string;
    name: string;
    quantity: number;
    unitPrice: number;
    totalPrice: number;
    customizations?: unknown[];
  }>;
  [key: string]: unknown;
}

// ─────────────────────────────────────────────────────────────────
// Default retry policy
// ─────────────────────────────────────────────────────────────────

const DEFAULT_RETRY_POLICY = {
  maxAttempts: 3,
  backoffMs: [1000, 5000, 30000],
};

// ─────────────────────────────────────────────────────────────────
// Store POS Configuration CRUD
// ─────────────────────────────────────────────────────────────────

/**
 * Retrieve a store's POS configuration from the database.
 * Returns null if the store has no POS config.
 */
export async function getStorePosConfig(storeId: string): Promise<StorePosConfig | null> {
  const result = await query<StorePosConfigRow>(
    `SELECT * FROM ordering.store_pos_config WHERE store_id = $1`,
    [storeId]
  );

  const row = result.rows[0];
  if (!row) return null;

  // Load menu mappings for this store
  const mappingsResult = await query<PosMenuMappingRow>(
    `SELECT marcos_sku, pos_item_id, pos_modifier_group_ids, pos_modifier_ids
     FROM ordering.pos_menu_mappings WHERE store_id = $1`,
    [storeId]
  );

  const menuMappings: PosMenuMapping[] = mappingsResult.rows.map((m) => ({
    marcosSku: m.marcos_sku,
    posItemId: m.pos_item_id,
    ...(m.pos_modifier_group_ids && { posModifierGroupIds: m.pos_modifier_group_ids }),
    ...(m.pos_modifier_ids && { posModifierIds: m.pos_modifier_ids }),
  }));

  const settings = (row.settings ?? {}) as Record<string, unknown>;

  return {
    storeId: row.store_id,
    provider: row.provider as StorePosConfig['provider'],
    enabled: row.enabled,
    credentials: row.credentials,
    menuMappings,
    settings: {
      autoAcceptOrders: (settings.autoAcceptOrders as boolean) ?? false,
      syncMenuOnPush: (settings.syncMenuOnPush as boolean) ?? false,
      retryPolicy:
        (settings.retryPolicy as StorePosConfig['settings']['retryPolicy']) ?? DEFAULT_RETRY_POLICY,
    },
  };
}

/**
 * Save (upsert) a store's POS configuration.
 */
export async function saveStorePosConfig(
  storeId: string,
  config: Omit<StorePosConfig, 'storeId' | 'menuMappings'>
): Promise<void> {
  await query(
    `INSERT INTO ordering.store_pos_config (store_id, provider, enabled, credentials, settings, updated_at)
     VALUES ($1, $2, $3, $4, $5, NOW())
     ON CONFLICT (store_id)
     DO UPDATE SET provider = $2, enabled = $3, credentials = $4, settings = $5, updated_at = NOW()`,
    [
      storeId,
      config.provider,
      config.enabled,
      JSON.stringify(config.credentials),
      JSON.stringify(config.settings),
    ]
  );

  logger.info('Store POS config saved', {
    storeId,
    provider: config.provider,
    enabled: config.enabled,
  });
}

// ─────────────────────────────────────────────────────────────────
// Push Order to POS (with retry + idempotency)
// ─────────────────────────────────────────────────────────────────

/**
 * Push a confirmed order to the store's POS system.
 *
 * - Idempotent: if the order already has a pos_order_id, returns the cached result (SC-10).
 * - Retries transient errors (500, 503, ECONNREFUSED, ETIMEDOUT) with exponential backoff (SC-3).
 * - Does NOT retry non-retryable errors (401, 403, 422) (SC-3b).
 * - After retry exhaustion, publishes 'pos.order.push_failed' event.
 */
export async function pushOrderToPos(
  order: PosOrderInput,
  storeId: string
): Promise<PosOrderResult> {
  // SC-10: Idempotency check -- if order already pushed, return cached result
  const existingPos = await getOrderPosFields(order.id);
  if (existingPos?.pos_order_id) {
    logger.info('Order already pushed to POS (idempotent)', {
      orderId: order.id,
      posOrderId: existingPos.pos_order_id,
    });
    return {
      success: true,
      posOrderId: existingPos.pos_order_id,
    };
  }

  // Get store POS config
  const config = await getStorePosConfig(storeId);
  if (!config) {
    throw new Error(`No POS configuration found for store ${storeId}`);
  }

  if (!config.enabled) {
    throw new Error(`POS integration is disabled for store ${storeId}`);
  }

  // Resolve the adapter for this provider
  const adapter = getAdapter(config.provider);

  // Attempt push with retry logic
  const retryPolicy = config.settings.retryPolicy ?? DEFAULT_RETRY_POLICY;
  const maxAttempts = retryPolicy.maxAttempts;
  const backoffMs = retryPolicy.backoffMs;

  let lastError: PosError | Error | null = null;

  for (let attempt = 0; attempt <= maxAttempts; attempt++) {
    try {
      // Cast to Order type that the adapter expects
      const result = await adapter.pushOrder(order as never, config);

      if (result.success) {
        // Persist POS fields on the order
        await updateOrderPosFields(order.id, {
          posOrderId: result.posOrderId,
          posProvider: config.provider,
          posStatus: 'pushed',
        });

        // Publish success event
        await eventBus.publish('pos.order.pushed', {
          orderId: order.id,
          posProvider: config.provider,
          posOrderId: result.posOrderId,
        });

        logger.info('Order pushed to POS', {
          orderId: order.id,
          posProvider: config.provider,
          posOrderId: result.posOrderId,
          attempts: attempt + 1,
        });

        return result;
      }

      // Non-success result from adapter (non-throwing failure)
      throw new PosError(result.error || 'POS push failed', config.provider, false);
    } catch (error) {
      lastError = error as PosError | Error;

      // Classify error for retry decision
      const isRetryable = error instanceof PosError ? error.isRetryable : false;

      if (!isRetryable) {
        // SC-3b: Non-retryable error -- fail immediately
        logger.warn('POS push failed with non-retryable error', {
          orderId: order.id,
          posProvider: config.provider,
          error: (error as Error).message,
          attempt: attempt + 1,
        });
        break;
      }

      // SC-3: Transient error -- retry if attempts remain
      if (attempt < maxAttempts) {
        const delay = backoffMs[attempt] ?? backoffMs[backoffMs.length - 1];
        logger.warn('POS push failed, retrying', {
          orderId: order.id,
          posProvider: config.provider,
          error: (error as Error).message,
          attempt: attempt + 1,
          nextRetryMs: delay,
        });
        await sleep(delay);
      }
    }
  }

  // All retries exhausted or non-retryable error
  await updateOrderPosFields(order.id, {
    posProvider: config.provider,
    posStatus: 'push_failed',
  });

  // Publish dead-letter event
  const errorClassification =
    lastError instanceof PosError && !lastError.isRetryable ? 'non_retryable' : 'retries_exhausted';

  await eventBus.publish('pos.order.push_failed', {
    orderId: order.id,
    posProvider: config.provider,
    error: lastError?.message || 'Unknown error',
    classification: errorClassification,
  });

  logger.error('POS push failed permanently', {
    orderId: order.id,
    posProvider: config.provider,
    error: lastError?.message,
    classification: errorClassification,
  });

  return {
    success: false,
    posOrderId: '',
    error: lastError?.message || 'POS push failed',
  };
}

// ─────────────────────────────────────────────────────────────────
// DB helpers
// ─────────────────────────────────────────────────────────────────

async function getOrderPosFields(orderId: string): Promise<OrderPosRow | null> {
  const result = await query<OrderPosRow>(
    `SELECT pos_order_id, pos_provider, pos_status FROM ordering.orders WHERE id = $1`,
    [orderId]
  );
  return result.rows[0] || null;
}

async function updateOrderPosFields(
  orderId: string,
  fields: { posOrderId?: string; posProvider?: string; posStatus?: string }
): Promise<void> {
  const setClauses: string[] = [];
  const values: unknown[] = [];
  let paramIndex = 1;

  if (fields.posOrderId !== undefined) {
    setClauses.push(`pos_order_id = $${paramIndex++}`);
    values.push(fields.posOrderId);
  }
  if (fields.posProvider !== undefined) {
    setClauses.push(`pos_provider = $${paramIndex++}`);
    values.push(fields.posProvider);
  }
  if (fields.posStatus !== undefined) {
    setClauses.push(`pos_status = $${paramIndex++}`);
    values.push(fields.posStatus);
  }

  if (fields.posOrderId) {
    setClauses.push(`pos_pushed_at = NOW()`);
  }

  setClauses.push(`updated_at = NOW()`);
  values.push(orderId);

  await query(
    `UPDATE ordering.orders SET ${setClauses.join(', ')} WHERE id = $${paramIndex}`,
    values
  );
}

// ─────────────────────────────────────────────────────────────────
// Utilities
// ─────────────────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Export sleep for testing
export { sleep as _sleep };
