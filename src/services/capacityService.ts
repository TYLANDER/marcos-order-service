import axios from 'axios';
import logger from '../utils/logger';
import { getRedis } from '../utils/redis';
import type {
  CapacitySettings,
  StorePauseState,
  OrderCapacityInfo,
  OrderType,
} from '../types/shared';

const PREDICTION_SERVICE_URL =
  process.env.DELIVERY_PREDICTION_SERVICE_URL || 'http://localhost:3003';

const REDIS_KEY_SETTINGS = (storeId: string) => `capacity:settings:${storeId}`;
const REDIS_KEY_PAUSE = (storeId: string) => `capacity:pause:${storeId}`;

const DEFAULT_SETTINGS: Omit<CapacitySettings, 'storeId' | 'updatedAt' | 'updatedBy'> = {
  highDemandThreshold: 30,
  demandMessage: 'High demand right now — your order may take longer than usual',
  orderTypePriority: [],
};

function classifyQueueDepth(currentLoad: number): OrderCapacityInfo['queueDepth'] {
  if (currentLoad < 0.4) return 'LIGHT';
  if (currentLoad < 0.65) return 'MODERATE';
  if (currentLoad < 0.85) return 'BUSY';
  return 'VERY_BUSY';
}

class CapacityService {
  /**
   * Fast Redis-only check — is this store paused for the given order type?
   * Fail-open: if Redis is down, returns unpaused.
   */
  async isStorePaused(
    storeId: string,
    orderType?: string
  ): Promise<{ paused: boolean; reason?: string; pausedBy?: string }> {
    try {
      const redis = getRedis();
      const raw = await redis.get(REDIS_KEY_PAUSE(storeId));

      if (!raw) {
        return { paused: false };
      }

      const state: StorePauseState = JSON.parse(raw);

      if (!state.paused) {
        return { paused: false };
      }

      // Check if this specific order type is paused
      if (orderType && state.pausedOrderTypes && state.pausedOrderTypes.length > 0) {
        const isPausedType = state.pausedOrderTypes.includes(orderType as OrderType);
        if (!isPausedType) {
          return { paused: false };
        }
      }

      return {
        paused: true,
        reason: state.pauseReason,
        pausedBy: state.pausedBy,
      };
    } catch (error) {
      logger.error('Failed to check pause state (fail-open):', error);
      return { paused: false };
    }
  }

  /**
   * Call prediction service for capacity data, determine high-demand status.
   * Called AFTER order creation to enrich response (non-blocking to order flow).
   * Fail-open: returns null if prediction service is unreachable.
   */
  async getCapacityInfo(storeId: string): Promise<OrderCapacityInfo | null> {
    try {
      const settings = await this.getSettings(storeId);

      const response = await axios.get(
        `${PREDICTION_SERVICE_URL}/api/v1/stores/${storeId}/capacity`,
        { timeout: 2000 }
      );

      const data = response.data;
      const currentLoad: number = data.currentLoad ?? 0;
      const estimatedWaitTime: number = data.estimatedWaitTime ?? 0;
      const highDemand = estimatedWaitTime >= settings.highDemandThreshold;

      const info: OrderCapacityInfo = {
        currentLoad,
        estimatedWaitTime,
        highDemand,
        queueDepth: classifyQueueDepth(currentLoad),
      };

      if (highDemand) {
        info.demandMessage = settings.demandMessage;
      }

      return info;
    } catch (error) {
      logger.error('Failed to get capacity info (fail-open):', error);
      return null;
    }
  }

  /**
   * Get per-store capacity settings from Redis, with defaults.
   */
  async getSettings(storeId: string): Promise<CapacitySettings> {
    try {
      const redis = getRedis();
      const raw = await redis.get(REDIS_KEY_SETTINGS(storeId));

      if (raw) {
        return JSON.parse(raw) as CapacitySettings;
      }
    } catch (error) {
      logger.error('Failed to get capacity settings (using defaults):', error);
    }

    // Return defaults
    return {
      storeId,
      ...DEFAULT_SETTINGS,
      updatedAt: new Date().toISOString(),
      updatedBy: 'system',
    };
  }

  /**
   * Update per-store capacity settings in Redis.
   */
  async updateSettings(
    storeId: string,
    updates: Partial<
      Pick<CapacitySettings, 'highDemandThreshold' | 'demandMessage' | 'orderTypePriority'>
    >,
    updatedBy: string
  ): Promise<CapacitySettings> {
    const current = await this.getSettings(storeId);

    const updated: CapacitySettings = {
      ...current,
      ...updates,
      storeId,
      updatedAt: new Date().toISOString(),
      updatedBy,
    };

    const redis = getRedis();
    await redis.set(REDIS_KEY_SETTINGS(storeId), JSON.stringify(updated));

    return updated;
  }

  /**
   * Pause ordering for a store. Only paused order types are blocked.
   * If orderTypes is empty/undefined, all types are paused.
   */
  async pauseStore(
    storeId: string,
    reason: string,
    userId: string,
    orderTypes?: OrderType[]
  ): Promise<StorePauseState> {
    const state: StorePauseState = {
      paused: true,
      pauseReason: reason,
      pausedBy: userId,
      pausedAt: new Date().toISOString(),
      pausedOrderTypes: orderTypes,
    };

    const redis = getRedis();
    await redis.set(REDIS_KEY_PAUSE(storeId), JSON.stringify(state));

    return state;
  }

  /**
   * Unpause ordering for a store.
   */
  async unpauseStore(storeId: string, _userId: string): Promise<StorePauseState> {
    const state: StorePauseState = {
      paused: false,
    };

    const redis = getRedis();
    await redis.set(REDIS_KEY_PAUSE(storeId), JSON.stringify(state));

    return state;
  }

  /**
   * Get full pause state for a store (for status endpoint).
   */
  async getPauseState(storeId: string): Promise<StorePauseState> {
    try {
      const redis = getRedis();
      const raw = await redis.get(REDIS_KEY_PAUSE(storeId));

      if (raw) {
        return JSON.parse(raw) as StorePauseState;
      }
    } catch (error) {
      logger.error('Failed to get pause state:', error);
    }

    return { paused: false };
  }
}

export default new CapacityService();
