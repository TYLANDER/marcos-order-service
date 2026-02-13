/**
 * POS Service Tests
 *
 * Validates:
 * - pushOrderToPos orchestration flow (SC-1)
 * - Retry with exponential backoff on transient errors (SC-3)
 * - No retry on non-retryable errors (SC-3b)
 * - Idempotency: duplicate pushes return cached result (SC-10)
 * - Store POS config CRUD
 */

// Mock DB connection
const mockQuery = jest.fn();
jest.mock('../../db/connection', () => ({
  query: (...args) => mockQuery(...args),
}));

// Mock event bus
const mockPublish = jest.fn().mockResolvedValue(undefined);
jest.mock('../../events/eventBus', () => ({
  eventBus: {
    publish: (...args) => mockPublish(...args),
  },
}));

// Mock logger
jest.mock('../../utils/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
}));

// Mock adapter factory
const mockPushOrder = jest.fn();
const mockAdapter = {
  provider: 'square',
  pushOrder: mockPushOrder,
  testConnection: jest.fn(),
  getMenu: jest.fn(),
  handleCallback: jest.fn(),
};
jest.mock('../../pos/posAdapterFactory', () => ({
  getAdapter: jest.fn().mockReturnValue(mockAdapter),
}));

// Mock sleep to avoid real delays in tests
jest.mock('../../pos/posService', () => {
  const actual = jest.requireActual('../../pos/posService');
  return {
    ...actual,
  };
});

const { pushOrderToPos, getStorePosConfig, saveStorePosConfig } = require('../../pos/posService');
const { PosError } = require('../../pos/types');
const { getAdapter } = require('../../pos/posAdapterFactory');

// ─────────────────────────────────────────────────────────────────
// Test fixtures
// ─────────────────────────────────────────────────────────────────

const mockOrder = {
  id: 'order_001',
  orderNumber: 'MP-TEST-001',
  storeId: 'store_001',
  status: 'confirmed',
  items: [
    {
      id: 'item_1',
      menuItemId: 'PIZ-PEPP-LG',
      name: 'Large Pepperoni Pizza',
      quantity: 1,
      unitPrice: 1299,
      totalPrice: 1299,
    },
  ],
  subtotal: 1299,
  taxAmount: 100,
  deliveryFee: 399,
  serviceFee: 0,
  tipAmount: 200,
  discountAmount: 0,
  totalAmount: 1998,
  paymentStatus: 'succeeded',
  source: 'web',
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

const mockConfigRow = {
  id: 'cfg_001',
  store_id: 'store_001',
  provider: 'square',
  enabled: true,
  credentials: { squareAccessToken: 'test_token', squareLocationId: 'loc_001' },
  settings: {
    autoAcceptOrders: true,
    syncMenuOnPush: false,
    retryPolicy: { maxAttempts: 3, backoffMs: [0, 0, 0] }, // Zero delay for tests
  },
  created_at: '2026-02-10T00:00:00Z',
  updated_at: '2026-02-10T00:00:00Z',
};

const mockMappingRows = [
  {
    marcos_sku: 'PIZ-PEPP-LG',
    pos_item_id: 'SQ_VAR_001',
    pos_modifier_group_ids: null,
    pos_modifier_ids: { PEP: 'SQ_MOD_PEP' },
  },
];

// ─────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────

/**
 * Set up DB mocks for a standard push flow:
 * 1. getOrderPosFields -> no existing pos_order_id
 * 2. getStorePosConfig -> config row
 * 3. getMenuMappings -> mapping rows
 *
 * Note: does NOT include the updateOrderPosFields mock -- caller adds as needed.
 */
function setupStandardMocks() {
  mockQuery
    // 1. getOrderPosFields (idempotency check)
    .mockResolvedValueOnce({ rows: [{ pos_order_id: null, pos_provider: null, pos_status: null }] })
    // 2. getStorePosConfig
    .mockResolvedValueOnce({ rows: [mockConfigRow] })
    // 3. menu mappings
    .mockResolvedValueOnce({ rows: mockMappingRows });
}

// ─────────────────────────────────────────────────────────────────
// Tests
// ─────────────────────────────────────────────────────────────────

describe('POS Service', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  // ─────────────────────────────────────────────────────────────
  // getStorePosConfig
  // ─────────────────────────────────────────────────────────────

  describe('getStorePosConfig', () => {
    it('should return config when store has POS configured', async () => {
      mockQuery
        .mockResolvedValueOnce({ rows: [mockConfigRow] })
        .mockResolvedValueOnce({ rows: mockMappingRows });

      const config = await getStorePosConfig('store_001');

      expect(config).not.toBeNull();
      expect(config.storeId).toBe('store_001');
      expect(config.provider).toBe('square');
      expect(config.enabled).toBe(true);
      expect(config.credentials).toEqual(mockConfigRow.credentials);
      expect(config.menuMappings).toHaveLength(1);
      expect(config.menuMappings[0].marcosSku).toBe('PIZ-PEPP-LG');
    });

    it('should return null when store has no POS config', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] });

      const config = await getStorePosConfig('store_no_pos');
      expect(config).toBeNull();
    });

    it('should use default retry policy when none is configured', async () => {
      const configWithoutRetry = { ...mockConfigRow, settings: {} };
      mockQuery
        .mockResolvedValueOnce({ rows: [configWithoutRetry] })
        .mockResolvedValueOnce({ rows: [] });

      const config = await getStorePosConfig('store_001');
      expect(config.settings.retryPolicy).toEqual({
        maxAttempts: 3,
        backoffMs: [1000, 5000, 30000],
      });
    });
  });

  // ─────────────────────────────────────────────────────────────
  // saveStorePosConfig
  // ─────────────────────────────────────────────────────────────

  describe('saveStorePosConfig', () => {
    it('should upsert store POS config', async () => {
      mockQuery.mockResolvedValueOnce({ rows: [] });

      await saveStorePosConfig('store_001', {
        provider: 'square',
        enabled: true,
        credentials: { squareAccessToken: 'tok_123' },
        settings: {
          autoAcceptOrders: true,
          syncMenuOnPush: false,
          retryPolicy: { maxAttempts: 3, backoffMs: [1000] },
        },
      });

      expect(mockQuery).toHaveBeenCalledTimes(1);
      expect(mockQuery.mock.calls[0][0]).toContain('INSERT INTO ordering.store_pos_config');
      expect(mockQuery.mock.calls[0][0]).toContain('ON CONFLICT (store_id)');
      expect(mockQuery.mock.calls[0][1][0]).toBe('store_001');
      expect(mockQuery.mock.calls[0][1][1]).toBe('square');
    });
  });

  // ─────────────────────────────────────────────────────────────
  // pushOrderToPos - Happy Path
  // ─────────────────────────────────────────────────────────────

  describe('pushOrderToPos - happy path', () => {
    it('should push order and return success', async () => {
      setupStandardMocks();
      // 4. updateOrderPosFields on success
      mockQuery.mockResolvedValueOnce({ rows: [] });

      mockPushOrder.mockResolvedValueOnce({
        success: true,
        posOrderId: 'sq_order_abc',
        posOrderNumber: 'SQ-1234',
      });

      const result = await pushOrderToPos(mockOrder, 'store_001');

      expect(result.success).toBe(true);
      expect(result.posOrderId).toBe('sq_order_abc');
      expect(mockPushOrder).toHaveBeenCalledTimes(1);

      // Verify order was updated with POS fields
      const updateCall = mockQuery.mock.calls[3]; // 4th call is the update
      expect(updateCall[0]).toContain('UPDATE ordering.orders SET');
      expect(updateCall[1]).toContain('sq_order_abc'); // pos_order_id

      // Verify success event was published
      expect(mockPublish).toHaveBeenCalledWith('pos.order.pushed', {
        orderId: 'order_001',
        posProvider: 'square',
        posOrderId: 'sq_order_abc',
      });
    });

    it('should resolve adapter for the configured provider', async () => {
      setupStandardMocks();
      mockQuery.mockResolvedValueOnce({ rows: [] }); // updateOrderPosFields

      mockPushOrder.mockResolvedValueOnce({
        success: true,
        posOrderId: 'sq_order_abc',
      });

      await pushOrderToPos(mockOrder, 'store_001');

      expect(getAdapter).toHaveBeenCalledWith('square');
    });
  });

  // ─────────────────────────────────────────────────────────────
  // pushOrderToPos - Idempotency (SC-10)
  // ─────────────────────────────────────────────────────────────

  describe('pushOrderToPos - idempotency (SC-10)', () => {
    it('should return cached result when order already has pos_order_id', async () => {
      // Order already pushed -- pos_order_id exists
      mockQuery.mockResolvedValueOnce({
        rows: [{ pos_order_id: 'sq_existing_123', pos_provider: 'square', pos_status: 'pushed' }],
      });

      const result = await pushOrderToPos(mockOrder, 'store_001');

      expect(result.success).toBe(true);
      expect(result.posOrderId).toBe('sq_existing_123');
      // Adapter should NOT have been called
      expect(mockPushOrder).not.toHaveBeenCalled();
      // No events published
      expect(mockPublish).not.toHaveBeenCalled();
    });

    it('should proceed with push when pos_order_id is null', async () => {
      setupStandardMocks();
      mockQuery.mockResolvedValueOnce({ rows: [] }); // updateOrderPosFields

      mockPushOrder.mockResolvedValueOnce({
        success: true,
        posOrderId: 'sq_new_order',
      });

      const result = await pushOrderToPos(mockOrder, 'store_001');

      expect(result.success).toBe(true);
      expect(result.posOrderId).toBe('sq_new_order');
      expect(mockPushOrder).toHaveBeenCalledTimes(1);
    });
  });

  // ─────────────────────────────────────────────────────────────
  // pushOrderToPos - Retry on transient errors (SC-3)
  // ─────────────────────────────────────────────────────────────

  describe('pushOrderToPos - retries on transient errors (SC-3)', () => {
    it('should retry 3 times on transient errors then publish push_failed', async () => {
      setupStandardMocks();
      // updateOrderPosFields on failure path
      mockQuery.mockResolvedValueOnce({ rows: [] });

      // All 4 attempts fail with transient error (1 initial + 3 retries)
      const transientError = new PosError('Service unavailable', 'square', true, 503);
      mockPushOrder
        .mockRejectedValueOnce(transientError)
        .mockRejectedValueOnce(transientError)
        .mockRejectedValueOnce(transientError)
        .mockRejectedValueOnce(transientError);

      const result = await pushOrderToPos(mockOrder, 'store_001');

      // Adapter should have been called exactly 4 times (1 initial + 3 retries)
      expect(mockPushOrder).toHaveBeenCalledTimes(4);

      expect(result.success).toBe(false);
      expect(result.error).toBe('Service unavailable');

      // Verify dead-letter event was published
      expect(mockPublish).toHaveBeenCalledWith(
        'pos.order.push_failed',
        expect.objectContaining({
          orderId: 'order_001',
          posProvider: 'square',
          classification: 'retries_exhausted',
        })
      );
    });

    it('should succeed on second attempt after transient failure', async () => {
      setupStandardMocks();
      // updateOrderPosFields on success
      mockQuery.mockResolvedValueOnce({ rows: [] });

      const transientError = new PosError('Timeout', 'square', true, 503);
      mockPushOrder.mockRejectedValueOnce(transientError).mockResolvedValueOnce({
        success: true,
        posOrderId: 'sq_order_retry_success',
      });

      const result = await pushOrderToPos(mockOrder, 'store_001');

      expect(mockPushOrder).toHaveBeenCalledTimes(2);
      expect(result.success).toBe(true);
      expect(result.posOrderId).toBe('sq_order_retry_success');
    });
  });

  // ─────────────────────────────────────────────────────────────
  // pushOrderToPos - No retry on non-retryable errors (SC-3b)
  // ─────────────────────────────────────────────────────────────

  describe('pushOrderToPos - no retry on non-retryable errors (SC-3b)', () => {
    it('should not retry on 401 auth error', async () => {
      setupStandardMocks();
      // updateOrderPosFields on failure path
      mockQuery.mockResolvedValueOnce({ rows: [] });

      const authError = new PosError('Authentication failed', 'square', false, 401);
      mockPushOrder.mockRejectedValueOnce(authError);

      const result = await pushOrderToPos(mockOrder, 'store_001');

      // Adapter should have been called exactly 1 time (no retries)
      expect(mockPushOrder).toHaveBeenCalledTimes(1);

      expect(result.success).toBe(false);
      expect(result.error).toBe('Authentication failed');

      // Verify dead-letter event with non_retryable classification
      expect(mockPublish).toHaveBeenCalledWith(
        'pos.order.push_failed',
        expect.objectContaining({
          orderId: 'order_001',
          classification: 'non_retryable',
        })
      );
    });

    it('should not retry on 403 forbidden error', async () => {
      setupStandardMocks();
      mockQuery.mockResolvedValueOnce({ rows: [] }); // updateOrderPosFields

      const forbiddenError = new PosError('Forbidden', 'square', false, 403);
      mockPushOrder.mockRejectedValueOnce(forbiddenError);

      const result = await pushOrderToPos(mockOrder, 'store_001');

      expect(mockPushOrder).toHaveBeenCalledTimes(1);
      expect(result.success).toBe(false);
    });

    it('should not retry on 422 validation error', async () => {
      setupStandardMocks();
      mockQuery.mockResolvedValueOnce({ rows: [] }); // updateOrderPosFields

      const validationError = new PosError('Invalid order payload', 'square', false, 422);
      mockPushOrder.mockRejectedValueOnce(validationError);

      const result = await pushOrderToPos(mockOrder, 'store_001');

      expect(mockPushOrder).toHaveBeenCalledTimes(1);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Invalid order payload');
    });
  });

  // ─────────────────────────────────────────────────────────────
  // pushOrderToPos - Error cases
  // ─────────────────────────────────────────────────────────────

  describe('pushOrderToPos - error cases', () => {
    it('should throw when store has no POS config', async () => {
      // Idempotency check: no existing push
      mockQuery.mockResolvedValueOnce({ rows: [{ pos_order_id: null }] });
      // Store config: not found
      mockQuery.mockResolvedValueOnce({ rows: [] });

      await expect(pushOrderToPos(mockOrder, 'store_no_pos')).rejects.toThrow(
        'No POS configuration found for store store_no_pos'
      );
    });

    it('should throw when store POS config is disabled', async () => {
      const disabledConfig = { ...mockConfigRow, enabled: false };
      mockQuery
        .mockResolvedValueOnce({ rows: [{ pos_order_id: null }] })
        .mockResolvedValueOnce({ rows: [disabledConfig] })
        .mockResolvedValueOnce({ rows: [] }); // menu mappings

      await expect(pushOrderToPos(mockOrder, 'store_001')).rejects.toThrow(
        'POS integration is disabled for store store_001'
      );
    });

    it('should update pos_status to push_failed on failure', async () => {
      setupStandardMocks();
      // updateOrderPosFields for failure path
      mockQuery.mockResolvedValueOnce({ rows: [] });

      const error = new PosError('Bad request', 'square', false, 422);
      mockPushOrder.mockRejectedValueOnce(error);

      await pushOrderToPos(mockOrder, 'store_001');

      // Find the UPDATE call for push_failed
      const updateCalls = mockQuery.mock.calls.filter((call) =>
        call[0].includes('UPDATE ordering.orders SET')
      );
      expect(updateCalls.length).toBeGreaterThan(0);

      const failureUpdate = updateCalls[updateCalls.length - 1];
      expect(failureUpdate[1]).toContain('push_failed');
    });
  });
});
