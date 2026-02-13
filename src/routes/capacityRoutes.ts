import { Router, Request, Response, NextFunction } from 'express';
import { authenticate, AuthenticatedRequest } from '../middleware/auth';
import capacityService from '../services/capacityService';
import { eventBus } from '../events/eventBus';
import type { OrderType } from '../types/shared';

const router = Router();

/** Extract storeId param as string (Express 5 params may be string | string[]) */
const getStoreId = (req: Request): string => {
  const id = req.params.storeId;
  return Array.isArray(id) ? id[0] : id;
};

/**
 * GET /api/v1/stores/:storeId/capacity/settings
 * Get current capacity settings for a store.
 */
router.get(
  '/:storeId/capacity/settings',
  authenticate({ roles: ['admin', 'manager'] }),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const storeId = getStoreId(req);
      const settings = await capacityService.getSettings(storeId);

      res.json({
        success: true,
        data: settings,
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * PUT /api/v1/stores/:storeId/capacity/settings
 * Update capacity settings for a store.
 */
router.put(
  '/:storeId/capacity/settings',
  authenticate({ roles: ['admin', 'manager'] }),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const storeId = getStoreId(req);
      const authReq = req as AuthenticatedRequest;
      const { highDemandThreshold, demandMessage, orderTypePriority } = req.body;

      const updates: Record<string, unknown> = {};
      if (highDemandThreshold !== undefined) updates.highDemandThreshold = highDemandThreshold;
      if (demandMessage !== undefined) updates.demandMessage = demandMessage;
      if (orderTypePriority !== undefined) updates.orderTypePriority = orderTypePriority;

      const settings = await capacityService.updateSettings(
        storeId,
        updates as {
          highDemandThreshold?: number;
          demandMessage?: string;
          orderTypePriority?: OrderType[];
        },
        authReq.user?.id || 'unknown'
      );

      res.json({
        success: true,
        data: settings,
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /api/v1/stores/:storeId/capacity/pause
 * Pause ordering for a store (manager/admin only).
 */
router.post(
  '/:storeId/capacity/pause',
  authenticate({ roles: ['admin', 'manager'] }),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const storeId = getStoreId(req);
      const authReq = req as AuthenticatedRequest;
      const { reason, orderTypes } = req.body as {
        reason?: string;
        orderTypes?: OrderType[];
      };

      const pauseState = await capacityService.pauseStore(
        storeId,
        reason || 'No reason provided',
        authReq.user?.id || 'unknown',
        orderTypes
      );

      // Publish store paused event
      await eventBus.publish('order.store_paused', {
        storeId,
        pauseReason: pauseState.pauseReason,
        pausedBy: pauseState.pausedBy,
        pausedAt: pauseState.pausedAt,
        pausedOrderTypes: pauseState.pausedOrderTypes,
        timestamp: new Date().toISOString(),
      });

      res.json({
        success: true,
        data: pauseState,
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /api/v1/stores/:storeId/capacity/unpause
 * Resume ordering for a store (manager/admin only).
 */
router.post(
  '/:storeId/capacity/unpause',
  authenticate({ roles: ['admin', 'manager'] }),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const storeId = getStoreId(req);
      const authReq = req as AuthenticatedRequest;

      const pauseState = await capacityService.unpauseStore(storeId, authReq.user?.id || 'unknown');

      // Publish store unpaused event
      await eventBus.publish('order.store_unpaused', {
        storeId,
        unpausedBy: authReq.user?.id,
        timestamp: new Date().toISOString(),
      });

      res.json({
        success: true,
        data: pauseState,
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * GET /api/v1/stores/:storeId/capacity/status
 * Get live capacity + pause state for a store.
 */
router.get(
  '/:storeId/capacity/status',
  authenticate({ roles: ['admin', 'manager', 'staff'] }),
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const storeId = getStoreId(req);

      const [capacityInfo, pauseState, settings] = await Promise.all([
        capacityService.getCapacityInfo(storeId),
        capacityService.getPauseState(storeId),
        capacityService.getSettings(storeId),
      ]);

      res.json({
        success: true,
        data: {
          storeId,
          capacity: capacityInfo,
          pauseState,
          settings,
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

export default router;
