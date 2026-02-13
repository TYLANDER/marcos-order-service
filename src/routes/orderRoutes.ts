import { Router } from 'express';
import orderController from '../controllers/orderController';
import { validateOrder } from '../validators/orderValidator';
import { authenticate } from '../middleware/auth';
// NOTE: Rate limiting is handled at the API Gateway level, not here.
// This simplifies debugging and prevents double rate limiting.
// See: services/api-gateway/src/middleware/rateLimiter.js

const router = Router();

/**
 * @openapi
 * /api/v1/orders:
 *   get:
 *     summary: List all orders
 *     tags: [Orders]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: page
 *         schema:
 *           type: integer
 *           default: 1
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           default: 20
 *     responses:
 *       200:
 *         description: List of orders
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 data:
 *                   type: array
 *                   items:
 *                     $ref: '#/components/schemas/Order'
 */
router.get('/', orderController.getAllOrders);

/**
 * @openapi
 * /api/v1/orders:
 *   post:
 *     summary: Create a new order
 *     tags: [Orders]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: header
 *         name: X-Idempotency-Key
 *         schema:
 *           type: string
 *         description: Unique key to prevent duplicate orders
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/CreateOrderRequest'
 *     responses:
 *       201:
 *         description: Order created successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 data:
 *                   $ref: '#/components/schemas/Order'
 *       400:
 *         $ref: '#/components/responses/ValidationError'
 *       429:
 *         description: Rate limit exceeded
 */
router.post('/', validateOrder, orderController.createOrder);

// ============================================
// IMPORTANT: Specific path routes MUST come before parameterized routes
// Otherwise /:orderId would match "customer" or "store" as an orderId
// ============================================

/**
 * @openapi
 * /api/v1/orders/customer/{customerId}:
 *   get:
 *     summary: Get orders for a customer
 *     tags: [Orders]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: customerId
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *       - in: query
 *         name: page
 *         schema:
 *           type: integer
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: Customer's orders
 */
router.get('/customer/:customerId', authenticate(), orderController.getCustomerOrders);

/**
 * @openapi
 * /api/v1/orders/store/{storeId}:
 *   get:
 *     summary: Get orders for a store
 *     tags: [Orders]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: storeId
 *         required: true
 *         schema:
 *           type: string
 *       - in: query
 *         name: status
 *         schema:
 *           type: string
 *       - in: query
 *         name: date
 *         schema:
 *           type: string
 *           format: date
 *     responses:
 *       200:
 *         description: Store orders
 */
router.get(
  '/store/:storeId',
  authenticate({ roles: ['admin', 'staff', 'manager'] }),
  orderController.getStoreOrders
);

// ============================================
// Parameterized routes come after specific paths
// ============================================

/**
 * @openapi
 * /api/v1/orders/{orderId}:
 *   get:
 *     summary: Get order by ID
 *     tags: [Orders]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: orderId
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     responses:
 *       200:
 *         description: Order details
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 data:
 *                   $ref: '#/components/schemas/Order'
 *       404:
 *         $ref: '#/components/responses/NotFound'
 */
router.get(
  '/:orderId',
  authenticate({ required: false }), // Optional auth for guest orders
  orderController.getOrder
);

/**
 * @openapi
 * /api/v1/orders/{orderId}/status:
 *   patch:
 *     summary: Update order status
 *     tags: [Orders]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: orderId
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - status
 *             properties:
 *               status:
 *                 type: string
 *                 enum: [confirmed, preparing, ready, out_for_delivery, completed, cancelled]
 *               notes:
 *                 type: string
 *     responses:
 *       200:
 *         description: Order updated
 *       400:
 *         description: Invalid status transition
 *       404:
 *         $ref: '#/components/responses/NotFound'
 */
router.patch(
  '/:orderId/status',
  authenticate({ roles: ['admin', 'staff'] }),
  orderController.updateOrderStatus
);

/**
 * @openapi
 * /api/v1/orders/{orderId}/cancel:
 *   post:
 *     summary: Cancel an order
 *     tags: [Orders]
 *     parameters:
 *       - in: path
 *         name: orderId
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               reason:
 *                 type: string
 *     responses:
 *       200:
 *         description: Order cancelled
 *       400:
 *         description: Order cannot be cancelled
 */
router.post('/:orderId/cancel', authenticate({ required: false }), orderController.cancelOrder);

/**
 * @openapi
 * /api/v1/orders/{orderId}/track:
 *   get:
 *     summary: Get order tracking information
 *     tags: [Orders]
 *     parameters:
 *       - in: path
 *         name: orderId
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Tracking information
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                 data:
 *                   type: object
 *                   properties:
 *                     orderId:
 *                       type: string
 *                     status:
 *                       type: string
 *                     estimatedDeliveryTime:
 *                       type: string
 *                       format: date-time
 *                     driverLocation:
 *                       type: object
 *                       properties:
 *                         latitude:
 *                           type: number
 *                         longitude:
 *                           type: number
 */
router.get('/:orderId/track', orderController.trackOrder);

/**
 * @openapi
 * /api/v1/orders/{orderId}/rate:
 *   post:
 *     summary: Rate an order
 *     tags: [Orders]
 *     parameters:
 *       - in: path
 *         name: orderId
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - rating
 *             properties:
 *               rating:
 *                 type: integer
 *                 minimum: 1
 *                 maximum: 5
 *               feedback:
 *                 type: string
 *     responses:
 *       200:
 *         description: Rating submitted
 */
router.post('/:orderId/rate', authenticate({ required: false }), orderController.rateOrder);

export default router;
