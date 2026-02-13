import { query, getClient } from '../db/connection';
import logger from '../utils/logger';

// Types for order data
interface OrderItem {
  menuItemId: string;
  variationId?: string;
  name?: string;
  quantity: number;
  unitPrice: number;
  customizations?: Record<string, unknown> | unknown[];
  specialInstructions?: string | null;
}

interface DeliveryInfo {
  addressId?: string;
  streetAddress?: string;
  streetAddress2?: string | null;
  street1?: string;
  street2?: string | null;
  city?: string;
  state?: string;
  zipCode?: string;
  latitude?: number | null;
  longitude?: number | null;
  contactName?: string | null;
  contactPhone?: string | null;
  instructions?: string | null;
  deliveryInstructions?: string | null;
  contactlessDelivery?: boolean;
  address?: {
    street1?: string;
    street2?: string;
    city?: string;
    state?: string;
    zipCode?: string;
    latitude?: number;
    longitude?: number;
  };
}

interface PaymentData {
  method?: string;
  tokenId?: string;
}

interface CreateOrderData {
  storeId: string;
  customerId?: string | null;
  orderType?: string;
  items: OrderItem[];
  paymentMethod?: string;
  payment?: PaymentData;
  paymentIntentId?: string;
  deliveryFee?: number;
  tipAmount?: number;
  specialInstructions?: string | null;
  source?: string;
  deliveryInfo?: DeliveryInfo;
  /** Marketplace order ID for third-party aggregator orders */
  marketplaceOrderId?: string;
  /** Marketplace provider for third-party aggregator orders */
  marketplaceProvider?: string;
}

interface OrderFilters {
  status?: string;
  date?: string;
  page?: number;
  limit?: number;
}

interface PaginatedResult<T> {
  items: T[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

interface PaymentRecordData {
  paymentIntentId: string;
  amount: number;
  currency?: string;
  status: string;
  method?: string;
}

interface RefundData {
  paymentIntentId: string;
  amount: number;
  refundId?: string;
}

interface DbOrderRow {
  id: string;
  order_number: string;
  store_id: string;
  customer_id: string | null;
  order_type: string;
  status: string;
  subtotal: string | number;
  tax_amount: string | number;
  delivery_fee: string | number;
  service_fee?: string | number;
  tip_amount: string | number;
  discount_amount?: string | number;
  total_amount: string | number;
  payment_method?: string;
  payment_intent_id?: string;
  payment_status?: string;
  last_4_digits?: string;
  card_type?: string;
  paid_at?: string;
  failure_reason?: string;
  promo_code?: string;
  applied_promotions?: unknown[];
  special_instructions?: string | null;
  source?: string;
  estimated_ready_time?: string;
  created_at: string;
  updated_at?: string;
  confirmed_at?: string;
  preparing_at?: string;
  ready_at?: string;
  out_for_delivery_at?: string;
  delivered_at?: string;
  completed_at?: string;
  cancelled_at?: string;
  cancellation_reason?: string;
  cancelled_by?: string;
  metadata?: Record<string, unknown>;
  items?: DbOrderItemRow[];
  delivery_info?: DbDeliveryInfo;
  previous_status?: string;
}

interface DbOrderItemRow {
  id: string;
  menuItemId?: string;
  menu_item_id?: string;
  variationId?: string;
  variation_id?: string;
  name?: string;
  description?: string;
  quantity: number | string;
  unitPrice?: string | number;
  unit_price?: string | number;
  totalPrice?: string | number;
  total_price?: string | number;
  customizations?: Record<string, unknown> | unknown[];
  specialInstructions?: string;
  special_instructions?: string;
}

interface DbDeliveryInfo {
  street_address?: string;
  street1?: string;
  street_address_2?: string;
  street2?: string;
  city?: string;
  state?: string;
  zip_code?: string;
  zipCode?: string;
  latitude?: number | null;
  longitude?: number | null;
  driver_id?: string;
  driver_name?: string;
  estimated_delivery_time?: string;
  actual_delivery_time?: string;
  delivery_instructions?: string;
  contactless_delivery?: boolean;
  delivery_photo_url?: string;
}

interface FormattedCustomization {
  name: string;
  value: string;
  priceModifier: number | null;
}

interface StatusHistoryEntry {
  previousStatus: string;
  newStatus: string;
  changedAt: string;
  changedBy: string;
  reason: string;
}

interface FormattedOrder {
  id: string;
  orderNumber: string;
  customerId: string | null;
  storeId: string;
  orderType: string;
  status: string;
  items: FormattedOrderItem[];
  pricing: {
    subtotal: number;
    tax: number;
    deliveryFee: number;
    serviceFee: number;
    tip: number;
    discount: number;
    total: number;
    promoCode: string | null;
    appliedPromotions: unknown[];
  };
  payment: {
    paymentId: string;
    method: string;
    status: string;
    transactionId: string | null;
    last4Digits: string | null;
    cardType: string | null;
    processedAt: string | null;
    failureReason: string | null;
  } | null;
  deliveryInfo: {
    address: {
      street1: string;
      street2: string | null;
      city: string;
      state: string;
      zipCode: string;
      latitude: number | null;
      longitude: number | null;
    };
    driverId: string | null;
    driverName: string | null;
    estimatedDeliveryTime: string | null;
    actualDeliveryTime: string | null;
    deliveryInstructions: string | null;
    contactlessDelivery: boolean;
    deliveryPhotoUrl: string | null;
  } | null;
  statusHistory: StatusHistoryEntry[];
  estimatedReadyTime: string;
  actualReadyTime: string | null;
  deliveredAt: string | null;
  specialInstructions: string | null;
  cancellationReason: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

interface FormattedOrderItem {
  id: string;
  menuItemId: string;
  name: string;
  description: string | null;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
  customizations: FormattedCustomization[];
  specialInstructions: string | null;
}

class OrderService {
  async getAllOrders(): Promise<FormattedOrder[]> {
    const ordersQuery = `
      SELECT o.*,
        COALESCE(json_agg(
          json_build_object(
            'id', oi.id,
            'menuItemId', oi.menu_item_id,
            'name', COALESCE(mi.name, 'Item'),
            'quantity', oi.quantity,
            'unitPrice', oi.unit_price,
            'customizations', oi.customizations
          )
        ) FILTER (WHERE oi.id IS NOT NULL), '[]') as items
      FROM ordering.orders o
      LEFT JOIN ordering.order_items oi ON o.id = oi.order_id
      LEFT JOIN core.menu_items mi ON oi.menu_item_id = mi.id
      GROUP BY o.id
      ORDER BY o.created_at DESC
      LIMIT 100
    `;

    const result = await query<DbOrderRow>(ordersQuery);
    return result.rows.map((row) => this.formatOrderResponse(row));
  }

  async createOrder(orderData: CreateOrderData): Promise<FormattedOrder> {
    const client = await getClient();

    try {
      await client.query('BEGIN');

      // Generate order number
      const orderNumber = this.generateOrderNumber();

      // Calculate totals
      const subtotal = orderData.items.reduce((sum, item) => {
        return sum + item.unitPrice * item.quantity;
      }, 0);

      const taxRate = 0.08; // 8% tax - should be configurable
      const taxAmount = subtotal * taxRate;
      // Handle both lowercase ('delivery') and capitalized ('Delivery') from iOS
      const isDelivery = orderData.orderType?.toLowerCase() === 'delivery';
      const deliveryFee = isDelivery ? orderData.deliveryFee || 3.99 : 0;
      const totalAmount = subtotal + taxAmount + deliveryFee + (orderData.tipAmount || 0);

      // Extract payment info - handle both flat and nested formats
      const paymentMethod = orderData.paymentMethod || orderData.payment?.method || 'card';
      const paymentIntentId = orderData.payment?.tokenId || orderData.paymentIntentId || null;

      // Insert order with payment_intent_id for Stripe tracking
      const orderQuery = `
        INSERT INTO ordering.orders (
          order_number, store_id, customer_id, order_type, status,
          subtotal, tax_amount, delivery_fee, tip_amount, total_amount,
          payment_method, payment_intent_id, special_instructions, source,
          marketplace_order_id, marketplace_provider
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
        RETURNING *
      `;

      // Normalize orderType to lowercase for database constraint compatibility
      // iOS sends 'Delivery'/'Pickup', database expects 'delivery'/'pickup'
      const normalizedOrderType = (orderData.orderType || 'pickup').toLowerCase();

      const orderValues = [
        orderNumber,
        orderData.storeId,
        orderData.customerId || null,
        normalizedOrderType,
        'pending',
        subtotal.toFixed(2),
        taxAmount.toFixed(2),
        deliveryFee.toFixed(2),
        (orderData.tipAmount || 0).toFixed(2),
        totalAmount.toFixed(2),
        paymentMethod,
        paymentIntentId, // Store Stripe PaymentIntent ID for webhook reconciliation
        orderData.specialInstructions || null,
        orderData.source || 'app',
        orderData.marketplaceOrderId || null,
        orderData.marketplaceProvider || null,
      ];

      // Log payment info for debugging
      logger.info('Creating order with payment info', {
        paymentMethod,
        paymentIntentId: paymentIntentId ? `${paymentIntentId.substring(0, 10)}...` : null,
        hasPaymentObject: !!orderData.payment,
      });

      const orderResult = await client.query<DbOrderRow>(orderQuery, orderValues);
      const order = orderResult.rows[0];

      // Insert order items
      for (const item of orderData.items) {
        const itemQuery = `
          INSERT INTO ordering.order_items (
            order_id, menu_item_id, variation_id, quantity,
            unit_price, total_price, customizations, special_instructions
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
          RETURNING *
        `;

        const itemValues = [
          order.id,
          item.menuItemId,
          item.variationId || null,
          item.quantity,
          item.unitPrice.toFixed(2),
          (item.unitPrice * item.quantity).toFixed(2),
          JSON.stringify(item.customizations || {}),
          item.specialInstructions || null,
        ];

        await client.query(itemQuery, itemValues);
      }

      // Insert delivery info if applicable - handle both iOS and web formats
      // Uses normalized lowercase orderType for comparison
      const isDeliveryOrder = normalizedOrderType === 'delivery';
      if (isDeliveryOrder && orderData.deliveryInfo) {
        const deliveryInfo = orderData.deliveryInfo;

        // Extract address fields - handle nested iOS format and flat format
        const streetAddress =
          deliveryInfo.streetAddress || deliveryInfo.street1 || deliveryInfo.address?.street1 || '';
        const streetAddress2 =
          deliveryInfo.streetAddress2 ||
          deliveryInfo.street2 ||
          deliveryInfo.address?.street2 ||
          null;
        const city = deliveryInfo.city || deliveryInfo.address?.city || '';
        const state = deliveryInfo.state || deliveryInfo.address?.state || '';
        const zipCode = deliveryInfo.zipCode || deliveryInfo.address?.zipCode || '';
        const latitude = deliveryInfo.latitude || deliveryInfo.address?.latitude || null;
        const longitude = deliveryInfo.longitude || deliveryInfo.address?.longitude || null;
        const instructions = deliveryInfo.instructions || deliveryInfo.deliveryInstructions || null;

        // Try to insert delivery info - gracefully handle if delivery schema doesn't exist
        // Use a savepoint so we can rollback just the delivery insert without aborting the whole transaction
        try {
          await client.query('SAVEPOINT delivery_insert');

          const deliveryQuery = `
            INSERT INTO delivery.deliveries (
              order_id, delivery_address_id, street_address, street_address_2,
              city, state, zip_code, latitude, longitude,
              contact_name, contact_phone, delivery_instructions, contactless_delivery
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
          `;

          const deliveryValues = [
            order.id,
            deliveryInfo.addressId || null,
            streetAddress,
            streetAddress2,
            city,
            state,
            zipCode,
            latitude,
            longitude,
            deliveryInfo.contactName || null,
            deliveryInfo.contactPhone || null,
            instructions,
            deliveryInfo.contactlessDelivery || false,
          ];

          await client.query(deliveryQuery, deliveryValues);
          await client.query('RELEASE SAVEPOINT delivery_insert');

          logger.info('Delivery info saved', {
            orderId: order.id,
            city,
            state,
            hasCoordinates: !!(latitude && longitude),
          });
        } catch (deliveryError) {
          // Rollback to savepoint to clear the aborted transaction state
          await client.query('ROLLBACK TO SAVEPOINT delivery_insert');

          const err = deliveryError as Error;
          // Log warning but don't fail the order if delivery table doesn't exist
          logger.warn('Could not save delivery info to delivery.deliveries table', {
            orderId: order.id,
            error: err.message,
            address: `${streetAddress}, ${city}, ${state} ${zipCode}`,
          });

          // Store delivery address in special_instructions as fallback
          // This ensures the address is not lost even if the delivery table is missing
          // Wrapped in its own try-catch to prevent losing the order if this also fails
          try {
            const deliveryAddressNote = `Delivery: ${streetAddress}, ${city}, ${state} ${zipCode}`;
            await client.query(
              `UPDATE ordering.orders SET
               special_instructions = CASE
                 WHEN special_instructions IS NULL OR special_instructions = '' THEN $1
                 ELSE special_instructions || ' | ' || $1
               END
               WHERE id = $2`,
              [deliveryAddressNote, order.id]
            );
            logger.info('Delivery address stored in special_instructions as fallback', {
              orderId: order.id,
              address: deliveryAddressNote,
            });
          } catch (fallbackError) {
            const fbErr = fallbackError as Error;
            // Log but don't fail - the order was created successfully
            // The address info is already logged above, so it won't be lost
            logger.error('Failed to store delivery address in special_instructions', {
              orderId: order.id,
              error: fbErr.message,
              address: `${streetAddress}, ${city}, ${state} ${zipCode}`,
            });
          }
        }
      }

      await client.query('COMMIT');

      // Fetch complete order with items
      const result = await this.getOrderById(order.id);
      if (!result) {
        throw new Error('Order created but could not be retrieved');
      }
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      logger.error('Failed to create order:', error);
      throw error;
    } finally {
      client.release();
    }
  }

  async getOrderById(orderId: string): Promise<FormattedOrder | null> {
    // Get order with items
    const orderQuery = `
      SELECT o.*,
        COALESCE(json_agg(
          json_build_object(
            'id', oi.id,
            'menuItemId', oi.menu_item_id,
            'variationId', oi.variation_id,
            'name', COALESCE(mi.name, oi.menu_item_id::text),
            'description', mi.description,
            'quantity', oi.quantity,
            'unitPrice', oi.unit_price,
            'totalPrice', oi.total_price,
            'customizations', oi.customizations,
            'specialInstructions', oi.special_instructions
          )
        ) FILTER (WHERE oi.id IS NOT NULL), '[]') as items
      FROM ordering.orders o
      LEFT JOIN ordering.order_items oi ON o.id = oi.order_id
      LEFT JOIN core.menu_items mi ON oi.menu_item_id = mi.id
      WHERE o.id = $1
      GROUP BY o.id
    `;

    const orderResult = await query<DbOrderRow>(orderQuery, [orderId]);
    if (!orderResult.rows[0]) return null;

    const row = orderResult.rows[0];

    // Get delivery info if it's a delivery order
    // Gracefully handle missing delivery table
    if (row.order_type === 'delivery') {
      try {
        const deliveryQuery = `
          SELECT * FROM delivery.deliveries WHERE order_id = $1
        `;
        const deliveryResult = await query<DbDeliveryInfo>(deliveryQuery, [orderId]);
        if (deliveryResult.rows[0]) {
          row.delivery_info = deliveryResult.rows[0];
        }
      } catch (deliveryError) {
        const err = deliveryError as Error;
        // Table doesn't exist - delivery info may be in special_instructions
        logger.warn('Could not fetch delivery info - table may not exist', {
          orderId,
          error: err.message,
        });
      }
    }

    // Format and return the response
    return this.formatOrderResponse(row);
  }

  async getCustomerOrders(
    customerId: string,
    options: { page?: number; limit?: number }
  ): Promise<PaginatedResult<DbOrderRow>> {
    const { page = 1, limit = 20 } = options;
    const offset = (page - 1) * limit;

    const countQuery = `
      SELECT COUNT(*) FROM ordering.orders WHERE customer_id = $1
    `;
    const countResult = await query<{ count: string }>(countQuery, [customerId]);
    const total = parseInt(countResult.rows[0].count);

    const ordersQuery = `
      SELECT o.*, COUNT(oi.id) as item_count
      FROM ordering.orders o
      LEFT JOIN ordering.order_items oi ON o.id = oi.order_id
      WHERE o.customer_id = $1
      GROUP BY o.id
      ORDER BY o.created_at DESC
      LIMIT $2 OFFSET $3
    `;

    const result = await query<DbOrderRow>(ordersQuery, [customerId, limit, offset]);

    return {
      items: result.rows,
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    };
  }

  async updateOrderStatus(
    orderId: string,
    newStatus: string,
    _metadata: Record<string, unknown> = {}
  ): Promise<DbOrderRow> {
    const validStatuses = [
      'pending',
      'pending_payment',
      'pending_authentication',
      'payment_failed',
      'confirmed',
      'preparing',
      'ready',
      'out_for_delivery',
      'completed',
      'cancelled',
    ];

    if (!validStatuses.includes(newStatus)) {
      throw new Error(`Invalid status: ${newStatus}`);
    }

    const updateQuery = `
      UPDATE ordering.orders
      SET status = $2,
          ${this.getStatusTimestamp(newStatus)} = NOW(),
          updated_at = NOW()
      WHERE id = $1
      RETURNING *, status as previous_status
    `;

    const result = await query<DbOrderRow>(updateQuery, [orderId, newStatus]);

    if (result.rows.length === 0) {
      throw new Error('Order not found');
    }

    return result.rows[0];
  }

  async cancelOrder(orderId: string, reason?: string): Promise<DbOrderRow> {
    return await this.updateOrderStatus(orderId, 'cancelled', { reason });
  }

  async getStoreOrders(
    storeId: string,
    filters: OrderFilters = {}
  ): Promise<PaginatedResult<DbOrderRow>> {
    const whereConditions = ['o.store_id = $1'];
    const params: unknown[] = [storeId];
    let paramCount = 1;

    if (filters.status) {
      paramCount++;
      whereConditions.push(`o.status = $${paramCount}`);
      params.push(filters.status);
    }

    if (filters.date) {
      paramCount++;
      whereConditions.push(`DATE(o.created_at) = $${paramCount}`);
      params.push(filters.date);
    }

    const countQuery = `
      SELECT COUNT(*) FROM ordering.orders o
      WHERE ${whereConditions.join(' AND ')}
    `;
    const countResult = await query<{ count: string }>(countQuery, params);
    const total = parseInt(countResult.rows[0].count);

    const { page = 1, limit = 50 } = filters;
    const offset = (page - 1) * limit;

    params.push(limit, offset);

    const ordersQuery = `
      SELECT o.*, c.first_name, c.last_name, c.phone_number,
             COUNT(oi.id) as item_count
      FROM ordering.orders o
      LEFT JOIN core.customers c ON o.customer_id = c.id
      LEFT JOIN ordering.order_items oi ON o.id = oi.order_id
      WHERE ${whereConditions.join(' AND ')}
      GROUP BY o.id, c.id
      ORDER BY o.created_at DESC
      LIMIT $${paramCount + 1} OFFSET $${paramCount + 2}
    `;

    const result = await query<DbOrderRow>(ordersQuery, params);

    return {
      items: result.rows,
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    };
  }

  async getOrderTracking(orderId: string): Promise<Record<string, unknown> | null> {
    try {
      const trackingQuery = `
        SELECT d.*, dl.latitude as current_lat, dl.longitude as current_lng,
               dl.recorded_at as last_update
        FROM delivery.deliveries d
        LEFT JOIN LATERAL (
          SELECT latitude, longitude, recorded_at
          FROM delivery.driver_locations
          WHERE order_id = $1
          ORDER BY recorded_at DESC
          LIMIT 1
        ) dl ON true
        WHERE d.order_id = $1
      `;

      const result = await query<Record<string, unknown>>(trackingQuery, [orderId]);
      return result.rows[0] || null;
    } catch (error) {
      const err = error as Error;
      // Delivery schema may not exist - return null for tracking
      logger.warn('Could not fetch order tracking - delivery tables may not exist', {
        orderId,
        error: err.message,
      });
      return null;
    }
  }

  async rateOrder(
    orderId: string,
    ratingData: Record<string, unknown>
  ): Promise<FormattedOrder | null> {
    // This would typically update a ratings table
    // For now, we'll just log it
    logger.info('Order rated', { orderId, ...ratingData });
    return await this.getOrderById(orderId);
  }

  /**
   * Record payment information for an order
   * Called by Stripe webhook when payment succeeds
   */
  async recordPayment(orderId: string, paymentData: PaymentRecordData): Promise<DbOrderRow> {
    const updateQuery = `
      UPDATE ordering.orders
      SET payment_intent_id = $2,
          payment_status = $3,
          paid_amount = $4,
          paid_at = NOW(),
          updated_at = NOW()
      WHERE id = $1
      RETURNING *
    `;

    const result = await query<DbOrderRow>(updateQuery, [
      orderId,
      paymentData.paymentIntentId,
      paymentData.status,
      paymentData.amount,
    ]);

    logger.info('Payment recorded', { orderId, ...paymentData });
    return result.rows[0];
  }

  /**
   * Record refund for an order
   * Called by Stripe webhook when refund is processed
   */
  async recordRefund(orderId: string, refundData: RefundData): Promise<DbOrderRow> {
    const updateQuery = `
      UPDATE ordering.orders
      SET refund_amount = COALESCE(refund_amount, 0) + $2,
          refund_id = $3,
          refunded_at = NOW(),
          updated_at = NOW()
      WHERE id = $1
      RETURNING *
    `;

    const result = await query<DbOrderRow>(updateQuery, [
      orderId,
      refundData.amount,
      refundData.refundId,
    ]);

    logger.info('Refund recorded', { orderId, ...refundData });
    return result.rows[0];
  }

  /**
   * Find order by Stripe PaymentIntent ID
   * Used by webhook to find order when processing refunds
   */
  async getOrderByPaymentIntent(paymentIntentId: string): Promise<DbOrderRow | null> {
    const orderQuery = `
      SELECT * FROM ordering.orders
      WHERE payment_intent_id = $1
    `;

    const result = await query<DbOrderRow>(orderQuery, [paymentIntentId]);
    return result.rows[0] || null;
  }

  /**
   * Find order by POS order ID
   * Used by POS webhook handler to find order when processing status updates
   */
  async getOrderByPosOrderId(posOrderId: string): Promise<DbOrderRow | null> {
    const orderQuery = `
      SELECT * FROM ordering.orders
      WHERE pos_order_id = $1
    `;

    const result = await query<DbOrderRow>(orderQuery, [posOrderId]);
    return result.rows[0] || null;
  }

  /**
   * Find order by marketplace provider and external order ID
   * Used by marketplace webhook handler for cancellation processing
   */
  async getOrderByMarketplaceId(
    provider: string,
    marketplaceOrderId: string
  ): Promise<DbOrderRow | null> {
    const orderQuery = `
      SELECT * FROM ordering.orders
      WHERE marketplace_provider = $1 AND marketplace_order_id = $2
    `;

    const result = await query<DbOrderRow>(orderQuery, [provider, marketplaceOrderId]);
    return result.rows[0] || null;
  }

  /**
   * Store idempotency key -> order mapping in database
   * Provides durability beyond Redis TTL
   */
  async storeIdempotencyKey(
    idempotencyKey: string,
    orderId: string
  ): Promise<{ key: string; order_id: string }> {
    const insertQuery = `
      INSERT INTO ordering.idempotency_keys (key, order_id, created_at, expires_at)
      VALUES ($1, $2, NOW(), NOW() + INTERVAL '7 days')
      ON CONFLICT (key) DO UPDATE SET order_id = $2
      RETURNING *
    `;

    const result = await query<{ key: string; order_id: string }>(insertQuery, [
      idempotencyKey,
      orderId,
    ]);
    return result.rows[0];
  }

  /**
   * Look up order by idempotency key
   */
  async getOrderByIdempotencyKey(idempotencyKey: string): Promise<DbOrderRow | null> {
    const lookupQuery = `
      SELECT o.* FROM ordering.orders o
      JOIN ordering.idempotency_keys ik ON ik.order_id = o.id
      WHERE ik.key = $1 AND ik.expires_at > NOW()
    `;

    const result = await query<DbOrderRow>(lookupQuery, [idempotencyKey]);
    return result.rows[0] || null;
  }

  generateOrderNumber(): string {
    const timestamp = Date.now().toString(36).toUpperCase();
    const random = Math.random().toString(36).substring(2, 6).toUpperCase();
    return `MP-${timestamp}-${random}`;
  }

  getStatusTimestamp(status: string): string {
    const timestampFields: Record<string, string> = {
      confirmed: 'confirmed_at',
      preparing: 'preparing_at',
      ready: 'ready_at',
      completed: 'completed_at',
      cancelled: 'cancelled_at',
    };
    return timestampFields[status] || 'updated_at';
  }

  /**
   * Format order response for iOS app compatibility
   * Returns nested structure with capitalized enums matching iOS expectations
   */
  formatOrderResponse(row: DbOrderRow): FormattedOrder {
    // Helper to capitalize enum values for iOS compatibility
    const capitalizeEnum = (value: string | undefined | null): string => {
      if (!value) return 'Pending';
      // Map backend values to iOS-expected values
      const enumMap: Record<string, string> = {
        // Order types
        delivery: 'Delivery',
        pickup: 'Pickup',
        dine_in: 'DineIn',
        // Order statuses
        pending: 'Pending',
        pending_payment: 'Pending',
        pending_authentication: 'Pending',
        payment_failed: 'Pending',
        confirmed: 'Confirmed',
        preparing: 'Preparing',
        ready: 'Ready',
        out_for_delivery: 'OutForDelivery',
        completed: 'Completed',
        cancelled: 'Cancelled',
        // Payment statuses
        succeeded: 'Completed',
        captured: 'Completed',
        authorized: 'Processing',
        requires_action: 'Processing',
        failed: 'Failed',
        refunded: 'Refunded',
        partial_refund: 'PartiallyRefunded',
      };
      return enumMap[value.toLowerCase()] || value;
    };

    // Helper to capitalize payment method
    const capitalizePaymentMethod = (method: string | undefined | null): string => {
      if (!method) return 'CreditCard';
      const methodMap: Record<string, string> = {
        credit_card: 'CreditCard',
        creditcard: 'CreditCard',
        debit_card: 'DebitCard',
        debitcard: 'DebitCard',
        apple_pay: 'ApplePay',
        applepay: 'ApplePay',
        google_pay: 'GooglePay',
        googlepay: 'GooglePay',
        gift_card: 'GiftCard',
        giftcard: 'GiftCard',
        cash: 'Cash',
        loyalty_points: 'LoyaltyPoints',
        loyaltypoints: 'LoyaltyPoints',
      };
      return methodMap[method.toLowerCase()] || method;
    };

    // Format items to match iOS OrderItemResponse
    const formatItems = (items: DbOrderItemRow[] | undefined): FormattedOrderItem[] => {
      if (!items || !Array.isArray(items)) return [];
      return items
        .filter((item) => item && item.id) // Filter out null items from LEFT JOIN
        .map((item) => ({
          id: item.id,
          menuItemId: item.menuItemId || item.menu_item_id || '',
          name: item.name || 'Item',
          description: item.description || null,
          quantity: parseInt(String(item.quantity)) || 1,
          unitPrice: parseFloat(String(item.unitPrice || item.unit_price)) || 0,
          totalPrice:
            parseFloat(String(item.totalPrice || item.total_price)) ||
            parseFloat(String(item.unitPrice || item.unit_price)) *
              parseInt(String(item.quantity || 1)),
          customizations: this.formatCustomizations(item.customizations),
          specialInstructions: item.specialInstructions || item.special_instructions || null,
        }));
    };

    // Calculate estimated ready time (30 minutes from now if not set)
    const estimatedReadyTime =
      row.estimated_ready_time || new Date(Date.now() + 30 * 60 * 1000).toISOString();

    // Build nested iOS-compatible response
    return {
      id: row.id,
      orderNumber: row.order_number,
      customerId: row.customer_id || null,
      storeId: row.store_id,
      orderType: capitalizeEnum(row.order_type),
      status: capitalizeEnum(row.status),

      // Nested items array matching iOS OrderItemResponse
      items: formatItems(row.items),

      // Nested pricing object matching iOS OrderPricingResponse
      pricing: {
        subtotal: parseFloat(String(row.subtotal)) || 0,
        tax: parseFloat(String(row.tax_amount)) || 0,
        deliveryFee: parseFloat(String(row.delivery_fee)) || 0,
        serviceFee: parseFloat(String(row.service_fee)) || 0,
        tip: parseFloat(String(row.tip_amount)) || 0,
        discount: parseFloat(String(row.discount_amount)) || 0,
        total: parseFloat(String(row.total_amount)) || 0,
        promoCode: row.promo_code || null,
        appliedPromotions: row.applied_promotions || [],
      },

      // Nested payment object matching iOS PaymentInfoResponse
      payment: row.payment_method
        ? {
            paymentId: row.payment_intent_id || row.id,
            method: capitalizePaymentMethod(row.payment_method),
            status: capitalizeEnum(row.payment_status || 'pending'),
            transactionId: row.payment_intent_id || null,
            last4Digits: row.last_4_digits || null,
            cardType: row.card_type || null,
            processedAt: row.paid_at || null,
            failureReason: row.failure_reason || null,
          }
        : null,

      // Nested delivery info matching iOS DeliveryInfoResponse
      deliveryInfo: row.delivery_info
        ? {
            address: {
              street1: row.delivery_info.street_address || row.delivery_info.street1 || '',
              street2: row.delivery_info.street_address_2 || row.delivery_info.street2 || null,
              city: row.delivery_info.city || '',
              state: row.delivery_info.state || '',
              zipCode: row.delivery_info.zip_code || row.delivery_info.zipCode || '',
              latitude: row.delivery_info.latitude || null,
              longitude: row.delivery_info.longitude || null,
            },
            driverId: row.delivery_info.driver_id || null,
            driverName: row.delivery_info.driver_name || null,
            estimatedDeliveryTime: row.delivery_info.estimated_delivery_time || null,
            actualDeliveryTime: row.delivery_info.actual_delivery_time || null,
            deliveryInstructions: row.delivery_info.delivery_instructions || null,
            contactlessDelivery: row.delivery_info.contactless_delivery || false,
            deliveryPhotoUrl: row.delivery_info.delivery_photo_url || null,
          }
        : null,

      // Status history array
      statusHistory: this.buildStatusHistory(row),

      // Timestamps
      estimatedReadyTime: estimatedReadyTime,
      actualReadyTime: row.ready_at || null,
      deliveredAt: row.delivered_at || null,
      specialInstructions: row.special_instructions || null,
      cancellationReason: row.cancellation_reason || null,

      // Metadata for additional info
      metadata: row.metadata || {},

      createdAt: row.created_at,
      updatedAt: row.updated_at || row.created_at,
    };
  }

  /**
   * Format customizations to match iOS ItemCustomizationResponse
   */
  formatCustomizations(
    customizations: Record<string, unknown> | unknown[] | undefined
  ): FormattedCustomization[] {
    if (!customizations) return [];

    // Handle both array and object formats
    if (Array.isArray(customizations)) {
      return customizations.map((item: unknown) => {
        const c = item as Record<string, unknown>;
        return {
          name: (c.name || c.key || '') as string,
          value: (c.value || '') as string,
          priceModifier: parseFloat(String(c.priceModifier || c.price_modifier)) || null,
        };
      });
    }

    // Convert object format to array
    if (typeof customizations === 'object') {
      return Object.entries(customizations).map(([name, value]) => ({
        name,
        value: typeof value === 'string' ? value : JSON.stringify(value),
        priceModifier: null,
      }));
    }

    return [];
  }

  /**
   * Build status history from order timestamps
   * Tracks actual previous status rather than assuming linear progression
   */
  buildStatusHistory(row: DbOrderRow): StatusHistoryEntry[] {
    const history: StatusHistoryEntry[] = [];

    // Track the last known status to properly set previousStatus
    let lastStatus = 'Pending';

    if (row.created_at) {
      history.push({
        previousStatus: 'Pending',
        newStatus: 'Pending',
        changedAt: row.created_at,
        changedBy: 'system',
        reason: 'Order placed',
      });
      lastStatus = 'Pending';
    }

    if (row.confirmed_at) {
      history.push({
        previousStatus: lastStatus,
        newStatus: 'Confirmed',
        changedAt: row.confirmed_at,
        changedBy: 'system',
        reason: 'Order confirmed',
      });
      lastStatus = 'Confirmed';
    }

    if (row.preparing_at) {
      history.push({
        previousStatus: lastStatus,
        newStatus: 'Preparing',
        changedAt: row.preparing_at,
        changedBy: 'staff',
        reason: 'Started preparation',
      });
      lastStatus = 'Preparing';
    }

    if (row.ready_at) {
      history.push({
        previousStatus: lastStatus,
        newStatus: 'Ready',
        changedAt: row.ready_at,
        changedBy: 'staff',
        reason: 'Order ready',
      });
      lastStatus = 'Ready';
    }

    // For delivery orders: Ready -> OutForDelivery -> Delivered -> Completed
    if (row.out_for_delivery_at) {
      history.push({
        previousStatus: lastStatus,
        newStatus: 'OutForDelivery',
        changedAt: row.out_for_delivery_at,
        changedBy: 'driver',
        reason: 'Out for delivery',
      });
      lastStatus = 'OutForDelivery';
    }

    if (row.delivered_at) {
      history.push({
        previousStatus: lastStatus,
        newStatus: 'Delivered',
        changedAt: row.delivered_at,
        changedBy: 'driver',
        reason: 'Order delivered',
      });
      lastStatus = 'Delivered';
    }

    if (row.completed_at) {
      history.push({
        previousStatus: lastStatus,
        newStatus: 'Completed',
        changedAt: row.completed_at,
        changedBy: 'system',
        reason: 'Order completed',
      });
    }

    if (row.cancelled_at) {
      // Always use the tracked lastStatus as previousStatus
      // This correctly shows what state the order was in before cancellation
      // (e.g., Pending->Cancelled, Preparing->Cancelled, etc.)
      history.push({
        previousStatus: lastStatus,
        newStatus: 'Cancelled',
        changedAt: row.cancelled_at,
        changedBy: row.cancelled_by || 'system',
        reason: row.cancellation_reason || 'Order cancelled',
      });
    }

    return history;
  }
}

export default new OrderService();
