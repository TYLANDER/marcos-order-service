import { Request, Response, NextFunction } from 'express';
import orderService from '../services/orderService';
import inventoryService from '../services/inventoryService';
import capacityService from '../services/capacityService';
import { eventBus, emitLocalEvent } from '../events/eventBus';
import logger from '../utils/logger';
import { getRedis } from '../utils/redis';
import { AuthenticatedRequest } from '../middleware/auth';
import { RedisClientType } from 'redis';

interface OrderRequestBody {
  storeId: string;
  customerId?: string;
  orderType?: string;
  items: Array<{
    menuItemId: string;
    variationId?: string;
    quantity: number;
    unitPrice: number;
  }>;
  idempotencyKey?: string;
  [key: string]: unknown;
}

interface UpdateStatusBody {
  status: string;
  notes?: string;
}

interface CancelBody {
  reason?: string;
}

interface RateBody {
  rating: number;
  feedback?: string;
  itemRatings?: Record<string, number>;
}

/**
 * Wait for an in-progress order to complete (for duplicate requests)
 * Polls Redis until the order is available or times out
 */
async function waitForOrderCompletion(
  idempotencyKey: string,
  redis: RedisClientType,
  res: Response
): Promise<Response> {
  const maxWaitTime = 30000; // 30 seconds max wait
  const pollInterval = 500; // Check every 500ms
  const startTime = Date.now();

  while (Date.now() - startTime < maxWaitTime) {
    // Check if order is now available
    const orderId = await redis.get(`idempotency:${idempotencyKey}`);

    if (orderId) {
      const order = await orderService.getOrderById(orderId);
      if (order) {
        logger.info('Returning order after wait', { idempotencyKey, orderId });
        return res.status(200).json({
          success: true,
          data: order,
          duplicate: true,
        });
      }
    }

    // Check if lock was released (processing failed)
    const lockExists = await redis.exists(`idempotency:lock:${idempotencyKey}`);
    if (!lockExists) {
      // Lock released but no order - original request failed
      // Return 409 to tell client to retry
      return res.status(409).json({
        success: false,
        message: 'Order processing failed. Please retry.',
        retryable: true,
      });
    }

    // Wait before next check
    await new Promise((resolve) => setTimeout(resolve, pollInterval));
  }

  // Timeout - let client retry
  return res.status(408).json({
    success: false,
    message: 'Order processing timeout. Please check order history or retry.',
    retryable: true,
  });
}

const orderController = {
  async getAllOrders(_req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const orders = await orderService.getAllOrders();
      res.json({
        success: true,
        data: orders,
        total: orders.length,
      });
    } catch (error) {
      next(error);
    }
  },

  async createOrder(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const orderData = req.body as OrderRequestBody;
      const idempotencyKey =
        (req.headers['x-idempotency-key'] as string) || orderData.idempotencyKey;
      const redis = getRedis();
      const authReq = req as AuthenticatedRequest;

      // Add customer ID from auth if available
      if (authReq.user) {
        orderData.customerId = authReq.user.id;
      }

      // ============================================
      // IDEMPOTENCY CHECK - Prevent duplicate orders
      // ============================================
      if (idempotencyKey) {
        const existingOrderId = await redis.get(`idempotency:${idempotencyKey}`);

        if (existingOrderId) {
          // Order already exists for this idempotency key
          logger.info('Duplicate order request detected', {
            idempotencyKey,
            existingOrderId,
          });

          // Return the existing order
          const existingOrder = await orderService.getOrderById(existingOrderId);

          if (existingOrder) {
            res.status(200).json({
              success: true,
              data: existingOrder,
              duplicate: true,
              message: 'Order already exists for this request',
            });
            return;
          }
        }

        // Lock this idempotency key for 10 minutes to prevent race conditions
        // Using SET NX (only set if not exists) with expiry
        const lockAcquired = await redis.set(
          `idempotency:lock:${idempotencyKey}`,
          'processing',
          { NX: true, EX: 600 } // 10 minute lock
        );

        if (!lockAcquired) {
          // Another request is already processing this order
          logger.warn('Order creation already in progress', { idempotencyKey });

          // Wait and return the order when it's ready
          await waitForOrderCompletion(idempotencyKey, redis, res);
          return;
        }
      }

      // ============================================
      // PAUSE CHECK - Block if store is manually paused
      // ============================================
      const pauseState = await capacityService.isStorePaused(
        orderData.storeId,
        orderData.orderType
      );

      if (pauseState.paused) {
        if (idempotencyKey) {
          await redis.del(`idempotency:lock:${idempotencyKey}`);
        }

        res.status(503).json({
          success: false,
          code: 'STORE_PAUSED',
          message: 'Store is not accepting orders right now',
          pauseReason: pauseState.reason,
          pausedBy: pauseState.pausedBy,
        });
        return;
      }

      // Validate inventory availability
      const inventoryCheck = await inventoryService.checkAvailability(
        orderData.storeId,
        orderData.items
      );

      if (!inventoryCheck.available) {
        // Clean up lock if validation fails
        if (idempotencyKey) {
          await redis.del(`idempotency:lock:${idempotencyKey}`);
        }

        res.status(400).json({
          success: false,
          message: 'Some items are not available',
          unavailableItems: inventoryCheck.unavailableItems,
        });
        return;
      }

      // Create order
      const order = await orderService.createOrder(orderData);

      // ============================================
      // Store idempotency key -> order mapping
      // ============================================
      if (idempotencyKey) {
        // Store mapping for 24 hours (allows retries for a day)
        await redis.setEx(
          `idempotency:${idempotencyKey}`,
          86400, // 24 hours
          order.id
        );

        // Also store in database for durability
        try {
          await orderService.storeIdempotencyKey(idempotencyKey, order.id);
        } catch (dbError) {
          const err = dbError as Error;
          logger.warn('Failed to store idempotency key in database', {
            idempotencyKey,
            orderId: order.id,
            error: err.message,
          });
          // Continue - Redis is sufficient for most cases
        }

        // Clean up lock
        await redis.del(`idempotency:lock:${idempotencyKey}`);
      }

      // Reserve inventory
      await inventoryService.reserveItems(order.id, order.storeId, orderData.items);

      // Publish order created event (RabbitMQ)
      await eventBus.publish('order.created', {
        orderId: order.id,
        storeId: order.storeId,
        customerId: order.customerId,
        total: order.pricing.total,
        items: order.items,
      });

      // Emit local event for WebSocket broadcast
      emitLocalEvent('order.created', order);

      // Cache order for quick retrieval
      await redis.setEx(
        `order:${order.id}`,
        3600, // 1 hour
        JSON.stringify(order)
      );

      // ============================================
      // CAPACITY ENRICHMENT - Non-blocking, fail-open
      // ============================================
      let capacityData = undefined;
      try {
        const capacityInfo = await capacityService.getCapacityInfo(order.storeId);
        if (capacityInfo) {
          capacityData = capacityInfo;

          // Publish high-demand event if applicable
          if (capacityInfo.highDemand) {
            await eventBus.publish('order.high_demand', {
              storeId: order.storeId,
              orderId: order.id,
              currentLoad: capacityInfo.currentLoad,
              estimatedWaitTime: capacityInfo.estimatedWaitTime,
              orderType: orderData.orderType,
              timestamp: new Date().toISOString(),
            });
          }
        }
      } catch (capacityError) {
        logger.error('Capacity enrichment failed (non-blocking):', capacityError);
      }

      logger.info('Order created successfully', {
        orderId: order.id,
        idempotencyKey,
        customerId: order.customerId,
      });

      const response: Record<string, unknown> = {
        success: true,
        data: order,
      };

      if (capacityData) {
        response.capacity = capacityData;
      }

      res.status(201).json(response);
    } catch (error) {
      // Clean up idempotency lock on error
      const idempotencyKey =
        (req.headers['x-idempotency-key'] as string) ||
        (req.body as OrderRequestBody)?.idempotencyKey;
      if (idempotencyKey) {
        const redis = getRedis();
        await redis.del(`idempotency:lock:${idempotencyKey}`);
      }
      next(error);
    }
  },

  async getOrder(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const orderId = req.params.orderId as string;
      const authReq = req as AuthenticatedRequest;

      // Try cache first
      const redis = getRedis();
      const cached = await redis.get(`order:${orderId}`);

      if (cached) {
        const order = JSON.parse(cached);

        // Verify access
        if (!authReq.user && order.customerId) {
          res.status(403).json({
            success: false,
            message: 'Access denied',
          });
          return;
        }

        res.json({
          success: true,
          data: order,
        });
        return;
      }

      // Get from database
      const order = await orderService.getOrderById(orderId);

      if (!order) {
        res.status(404).json({
          success: false,
          message: 'Order not found',
        });
        return;
      }

      // Verify access
      if (!authReq.user && order.customerId) {
        res.status(403).json({
          success: false,
          message: 'Access denied',
        });
        return;
      }

      // Cache for next time
      await redis.setEx(`order:${orderId}`, 3600, JSON.stringify(order));

      res.json({
        success: true,
        data: order,
      });
    } catch (error) {
      next(error);
    }
  },

  async getCustomerOrders(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const customerId = req.params.customerId as string;
      const { page = '1', limit = '20' } = req.query as { page?: string; limit?: string };
      const authReq = req as AuthenticatedRequest;

      // Verify access
      if (authReq.user?.id !== customerId && authReq.user?.role !== 'admin') {
        res.status(403).json({
          success: false,
          message: 'Access denied',
        });
        return;
      }

      const orders = await orderService.getCustomerOrders(customerId, {
        page: parseInt(page),
        limit: parseInt(limit),
      });

      res.json({
        success: true,
        data: orders.items,
        pagination: {
          page: orders.page,
          limit: orders.limit,
          total: orders.total,
          totalPages: orders.totalPages,
        },
      });
    } catch (error) {
      next(error);
    }
  },

  async updateOrderStatus(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const orderId = req.params.orderId as string;
      const { status, notes } = req.body as UpdateStatusBody;
      const authReq = req as AuthenticatedRequest;

      const order = await orderService.updateOrderStatus(orderId, status, {
        updatedBy: authReq.user?.id,
        notes,
      });

      // Publish status change event (RabbitMQ)
      await eventBus.publish('order.status.changed', {
        orderId: order.id,
        previousStatus: order.previous_status,
        newStatus: status,
        timestamp: new Date().toISOString(),
      });

      // Emit local event for WebSocket broadcast
      emitLocalEvent('order.updated', order);
      emitLocalEvent('order.status_changed', {
        orderId: order.id,
        previousStatus: order.previous_status,
        newStatus: status,
        order: order,
      });

      // Update cache
      const redis = getRedis();
      await redis.setEx(`order:${orderId}`, 3600, JSON.stringify(order));

      res.json({
        success: true,
        data: order,
      });
    } catch (error) {
      next(error);
    }
  },

  async cancelOrder(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const orderId = req.params.orderId as string;
      const { reason } = req.body as CancelBody;

      const order = await orderService.getOrderById(orderId);

      if (!order) {
        res.status(404).json({
          success: false,
          message: 'Order not found',
        });
        return;
      }

      // Check if order can be cancelled
      if (!['pending', 'confirmed', 'Pending', 'Confirmed'].includes(order.status)) {
        res.status(400).json({
          success: false,
          message: 'Order cannot be cancelled at this stage',
        });
        return;
      }

      // Cancel order
      const cancelledOrder = await orderService.cancelOrder(orderId, reason);

      // Release inventory
      await inventoryService.releaseItems(orderId);

      // Publish cancellation event
      await eventBus.publish('order.cancelled', {
        orderId: order.id,
        reason,
        refundAmount: order.pricing.total,
      });

      res.json({
        success: true,
        data: cancelledOrder,
      });
    } catch (error) {
      next(error);
    }
  },

  async getStoreOrders(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const storeId = req.params.storeId as string;
      const {
        status,
        date,
        page = '1',
        limit = '50',
      } = req.query as {
        status?: string;
        date?: string;
        page?: string;
        limit?: string;
      };

      const orders = await orderService.getStoreOrders(storeId, {
        status,
        date,
        page: parseInt(page),
        limit: parseInt(limit),
      });

      res.json({
        success: true,
        data: orders.items,
        pagination: {
          page: orders.page,
          limit: orders.limit,
          total: orders.total,
          totalPages: orders.totalPages,
        },
      });
    } catch (error) {
      next(error);
    }
  },

  async trackOrder(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const orderId = req.params.orderId as string;

      const tracking = await orderService.getOrderTracking(orderId);

      if (!tracking) {
        res.status(404).json({
          success: false,
          message: 'Tracking information not available',
        });
        return;
      }

      res.json({
        success: true,
        data: tracking,
      });
    } catch (error) {
      next(error);
    }
  },

  async rateOrder(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const orderId = req.params.orderId as string;
      const { rating, feedback, itemRatings } = req.body as RateBody;

      const order = await orderService.rateOrder(orderId, {
        rating,
        feedback,
        itemRatings,
      });

      // Publish rating event for analytics
      await eventBus.publish('order.rated', {
        orderId,
        rating,
        storeId: order?.storeId,
      });

      res.json({
        success: true,
        message: 'Thank you for your feedback!',
      });
    } catch (error) {
      next(error);
    }
  },
};

export default orderController;
