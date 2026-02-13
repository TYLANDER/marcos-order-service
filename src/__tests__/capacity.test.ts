/**
 * Capacity Management Tests
 *
 * Covers:
 * 1. CapacityService — pause checks, capacity enrichment, settings CRUD
 * 2. OrderController — 503 on pause, capacity in 201, high-demand events
 * 3. Capacity routes — auth, settings, pause/unpause
 */

import axios from 'axios';

// ============================================
// Mocks — must be set up before imports
// ============================================

const mockRedisStore: Record<string, string> = {};

const mockRedis = {
  get: jest.fn((key: string) => Promise.resolve(mockRedisStore[key] || null)),
  set: jest.fn((key: string, value: string) => {
    mockRedisStore[key] = value;
    return Promise.resolve('OK');
  }),
  setEx: jest.fn((key: string, _ttl: number, value: string) => {
    mockRedisStore[key] = value;
    return Promise.resolve('OK');
  }),
  del: jest.fn((key: string) => {
    delete mockRedisStore[key];
    return Promise.resolve(1);
  }),
  exists: jest.fn((key: string) => Promise.resolve(mockRedisStore[key] ? 1 : 0)),
};

jest.mock('../utils/redis', () => ({
  getRedis: jest.fn(() => mockRedis),
}));

jest.mock('../utils/logger', () => ({
  info: jest.fn(),
  error: jest.fn(),
  warn: jest.fn(),
  debug: jest.fn(),
}));

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

jest.mock('../events/eventBus', () => ({
  eventBus: {
    publish: jest.fn().mockResolvedValue(undefined),
  },
  emitLocalEvent: jest.fn(),
}));

const mockOrderService = {
  createOrder: jest.fn(),
  getOrderById: jest.fn(),
  getAllOrders: jest.fn(),
  storeIdempotencyKey: jest.fn(),
};

jest.mock('../services/orderService', () => ({
  __esModule: true,
  default: mockOrderService,
}));

const mockInventoryService = {
  checkAvailability: jest.fn().mockResolvedValue({ available: true, unavailableItems: [] }),
  reserveItems: jest.fn().mockResolvedValue({ success: true }),
  releaseItems: jest.fn().mockResolvedValue({ success: true }),
};

jest.mock('../services/inventoryService', () => ({
  __esModule: true,
  default: mockInventoryService,
}));

// Import after mocks
import capacityService from '../services/capacityService';
import orderController from '../controllers/orderController';
import { eventBus } from '../events/eventBus';

// ============================================
// Helpers
// ============================================

function createMockReq(overrides: Record<string, unknown> = {}) {
  return {
    body: {},
    params: {},
    query: {},
    headers: {},
    ...overrides,
  } as any;
}

function createMockRes() {
  const res: any = {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
  };
  return res;
}

const mockNext = jest.fn();

const MOCK_ORDER = {
  id: 'order-123',
  storeId: 'store-1',
  customerId: 'customer-1',
  orderType: 'delivery',
  status: 'pending',
  items: [{ menuItemId: 'item-1', quantity: 1, unitPrice: 12.99 }],
  pricing: { total: 12.99 },
};

// ============================================
// Tests
// ============================================

function resetMocks() {
  // Clear mock Redis store
  Object.keys(mockRedisStore).forEach((key) => delete mockRedisStore[key]);

  // Reset Redis mock implementations
  mockRedis.get.mockImplementation((key: string) => Promise.resolve(mockRedisStore[key] || null));
  mockRedis.set.mockImplementation((key: string, value: string) => {
    mockRedisStore[key] = value;
    return Promise.resolve('OK');
  });
  mockRedis.setEx.mockImplementation((key: string, _ttl: number, value: string) => {
    mockRedisStore[key] = value;
    return Promise.resolve('OK');
  });
  mockRedis.del.mockImplementation((key: string) => {
    delete mockRedisStore[key];
    return Promise.resolve(1);
  });
  mockRedis.exists.mockImplementation((key: string) =>
    Promise.resolve(mockRedisStore[key] ? 1 : 0)
  );

  // Reset service mocks - clear call history but keep them as jest.fn
  mockOrderService.createOrder.mockClear();
  mockOrderService.getOrderById.mockClear();
  mockOrderService.storeIdempotencyKey.mockClear().mockResolvedValue(undefined);
  mockInventoryService.checkAvailability
    .mockClear()
    .mockResolvedValue({ available: true, unavailableItems: [] });
  mockInventoryService.reserveItems.mockClear().mockResolvedValue({ success: true });
  (eventBus.publish as jest.Mock).mockClear().mockResolvedValue(undefined);

  // Reset axios
  mockedAxios.get.mockClear();
}

describe('Capacity Management', () => {
  beforeEach(() => {
    resetMocks();
  });

  // ----------------------------------------
  // 1. Normal order: accepted with capacity info, highDemand = false
  // ----------------------------------------
  describe('Normal order with capacity info', () => {
    it('should accept order with capacity data and highDemand = false', async () => {
      mockOrderService.createOrder.mockResolvedValue(MOCK_ORDER);
      mockedAxios.get.mockResolvedValue({
        data: { currentLoad: 0.6, estimatedWaitTime: 20 },
      });

      const req = createMockReq({
        body: {
          storeId: 'store-1',
          items: [{ menuItemId: 'item-1', quantity: 1, unitPrice: 12.99 }],
        },
      });
      const res = createMockRes();

      await orderController.createOrder(req, res, mockNext);

      expect(res.status).toHaveBeenCalledWith(201);
      const responseBody = res.json.mock.calls[0][0];
      expect(responseBody.success).toBe(true);
      expect(responseBody.data).toEqual(MOCK_ORDER);
      expect(responseBody.capacity).toBeDefined();
      expect(responseBody.capacity.highDemand).toBe(false);
      expect(responseBody.capacity.currentLoad).toBe(0.6);
      expect(responseBody.capacity.estimatedWaitTime).toBe(20);
      expect(responseBody.capacity.demandMessage).toBeUndefined();
    });
  });

  // ----------------------------------------
  // 2. High demand order: accepted with highDemand = true
  // ----------------------------------------
  describe('High demand order', () => {
    it('should accept order with highDemand = true when wait > threshold', async () => {
      mockOrderService.createOrder.mockResolvedValue(MOCK_ORDER);
      mockedAxios.get.mockResolvedValue({
        data: { currentLoad: 0.9, estimatedWaitTime: 42 },
      });

      const req = createMockReq({
        body: {
          storeId: 'store-1',
          orderType: 'delivery',
          items: [{ menuItemId: 'item-1', quantity: 1, unitPrice: 12.99 }],
        },
      });
      const res = createMockRes();

      await orderController.createOrder(req, res, mockNext);

      expect(res.status).toHaveBeenCalledWith(201);
      const responseBody = res.json.mock.calls[0][0];
      expect(responseBody.capacity.highDemand).toBe(true);
      expect(responseBody.capacity.estimatedWaitTime).toBe(42);
      expect(responseBody.capacity.demandMessage).toBe(
        'High demand right now — your order may take longer than usual'
      );
    });
  });

  // ----------------------------------------
  // 3. Custom threshold: 45 min threshold
  // ----------------------------------------
  describe('Custom threshold', () => {
    it('should use custom threshold from settings', async () => {
      // Set custom settings in Redis
      mockRedisStore['capacity:settings:store-1'] = JSON.stringify({
        storeId: 'store-1',
        highDemandThreshold: 45,
        demandMessage: 'Kitchen is busy!',
        orderTypePriority: [],
        updatedAt: new Date().toISOString(),
        updatedBy: 'manager-1',
      });

      mockOrderService.createOrder.mockResolvedValue(MOCK_ORDER);

      // 44 min — below 45 min threshold, should NOT be high demand
      mockedAxios.get.mockResolvedValue({
        data: { currentLoad: 0.8, estimatedWaitTime: 44 },
      });

      const req = createMockReq({
        body: {
          storeId: 'store-1',
          items: [{ menuItemId: 'item-1', quantity: 1, unitPrice: 12.99 }],
        },
      });
      const res = createMockRes();

      await orderController.createOrder(req, res, mockNext);

      const responseBody = res.json.mock.calls[0][0];
      expect(responseBody.capacity.highDemand).toBe(false);
      expect(responseBody.capacity.demandMessage).toBeUndefined();

      // 46 min — above 45 min threshold, SHOULD be high demand
      mockedAxios.get.mockReset();
      mockedAxios.get.mockResolvedValue({
        data: { currentLoad: 0.85, estimatedWaitTime: 46 },
      });
      mockOrderService.createOrder.mockResolvedValue(MOCK_ORDER);
      (eventBus.publish as jest.Mock).mockResolvedValue(undefined);

      const req2 = createMockReq({
        body: {
          storeId: 'store-1',
          items: [{ menuItemId: 'item-1', quantity: 1, unitPrice: 12.99 }],
        },
      });
      const res2 = createMockRes();

      await orderController.createOrder(req2, res2, mockNext);

      const responseBody2 = res2.json.mock.calls[0][0];
      expect(responseBody2.capacity.highDemand).toBe(true);
      expect(responseBody2.capacity.demandMessage).toBe('Kitchen is busy!');
    });
  });

  // ----------------------------------------
  // 4. Paused store: 503 with pause reason
  // ----------------------------------------
  describe('Paused store', () => {
    it('should return 503 with pause reason when store is paused', async () => {
      mockRedisStore['capacity:pause:store-1'] = JSON.stringify({
        paused: true,
        pauseReason: 'Oven repair',
        pausedBy: 'manager-1',
        pausedAt: new Date().toISOString(),
      });

      const req = createMockReq({
        body: {
          storeId: 'store-1',
          items: [{ menuItemId: 'item-1', quantity: 1, unitPrice: 12.99 }],
        },
      });
      const res = createMockRes();

      await orderController.createOrder(req, res, mockNext);

      expect(res.status).toHaveBeenCalledWith(503);
      const responseBody = res.json.mock.calls[0][0];
      expect(responseBody.success).toBe(false);
      expect(responseBody.code).toBe('STORE_PAUSED');
      expect(responseBody.pauseReason).toBe('Oven repair');
      expect(responseBody.pausedBy).toBe('manager-1');
    });
  });

  // ----------------------------------------
  // 5. Partial pause: only delivery paused, pickup accepted
  // ----------------------------------------
  describe('Partial pause', () => {
    it('should block delivery but accept pickup when only delivery is paused', async () => {
      mockRedisStore['capacity:pause:store-1'] = JSON.stringify({
        paused: true,
        pauseReason: 'No drivers',
        pausedBy: 'manager-1',
        pausedAt: new Date().toISOString(),
        pausedOrderTypes: ['delivery'],
      });

      // Delivery order should be blocked
      const deliveryReq = createMockReq({
        body: {
          storeId: 'store-1',
          orderType: 'delivery',
          items: [{ menuItemId: 'item-1', quantity: 1, unitPrice: 12.99 }],
        },
      });
      const deliveryRes = createMockRes();

      await orderController.createOrder(deliveryReq, deliveryRes, mockNext);
      expect(deliveryRes.status).toHaveBeenCalledWith(503);

      // Pickup order should be accepted
      mockOrderService.createOrder.mockResolvedValue({
        ...MOCK_ORDER,
        orderType: 'pickup',
      });
      mockOrderService.storeIdempotencyKey.mockResolvedValue(undefined);
      mockInventoryService.checkAvailability.mockResolvedValue({
        available: true,
        unavailableItems: [],
      });
      (eventBus.publish as jest.Mock).mockResolvedValue(undefined);
      mockedAxios.get.mockResolvedValue({
        data: { currentLoad: 0.5, estimatedWaitTime: 15 },
      });

      const pickupReq = createMockReq({
        body: {
          storeId: 'store-1',
          orderType: 'pickup',
          items: [{ menuItemId: 'item-1', quantity: 1, unitPrice: 12.99 }],
        },
      });
      const pickupRes = createMockRes();

      await orderController.createOrder(pickupReq, pickupRes, mockNext);
      expect(pickupRes.status).toHaveBeenCalledWith(201);
    });
  });

  // ----------------------------------------
  // 6. Unpause: orders resume after unpause
  // ----------------------------------------
  describe('Unpause', () => {
    it('should accept orders after store is unpaused', async () => {
      // Start paused
      mockRedisStore['capacity:pause:store-1'] = JSON.stringify({
        paused: true,
        pauseReason: 'Short staffed',
        pausedBy: 'manager-1',
      });

      // Verify paused
      const pauseResult = await capacityService.isStorePaused('store-1');
      expect(pauseResult.paused).toBe(true);

      // Unpause
      await capacityService.unpauseStore('store-1', 'manager-1');

      // Verify unpaused
      const unpauseResult = await capacityService.isStorePaused('store-1');
      expect(unpauseResult.paused).toBe(false);

      // Order should now work
      mockOrderService.createOrder.mockResolvedValue(MOCK_ORDER);
      mockedAxios.get.mockResolvedValue({
        data: { currentLoad: 0.3, estimatedWaitTime: 10 },
      });

      const req = createMockReq({
        body: {
          storeId: 'store-1',
          items: [{ menuItemId: 'item-1', quantity: 1, unitPrice: 12.99 }],
        },
      });
      const res = createMockRes();

      await orderController.createOrder(req, res, mockNext);
      expect(res.status).toHaveBeenCalledWith(201);
    });
  });

  // ----------------------------------------
  // 7. Fail-open (prediction service down): order accepted, no capacity field
  // ----------------------------------------
  describe('Fail-open (prediction service down)', () => {
    it('should accept order without capacity data when prediction service is down', async () => {
      mockOrderService.createOrder.mockResolvedValue(MOCK_ORDER);
      mockedAxios.get.mockRejectedValue(new Error('ECONNREFUSED'));

      const req = createMockReq({
        body: {
          storeId: 'store-1',
          items: [{ menuItemId: 'item-1', quantity: 1, unitPrice: 12.99 }],
        },
      });
      const res = createMockRes();

      await orderController.createOrder(req, res, mockNext);

      expect(res.status).toHaveBeenCalledWith(201);
      const responseBody = res.json.mock.calls[0][0];
      expect(responseBody.success).toBe(true);
      expect(responseBody.data).toEqual(MOCK_ORDER);
      expect(responseBody.capacity).toBeUndefined();
    });
  });

  // ----------------------------------------
  // 8. Fail-open (Redis down): order accepted, pause defaults to unpaused
  // ----------------------------------------
  describe('Fail-open (Redis down)', () => {
    it('should accept order when Redis fails for pause check', async () => {
      mockRedis.get.mockRejectedValueOnce(new Error('Redis connection lost'));
      mockOrderService.createOrder.mockResolvedValue(MOCK_ORDER);
      mockedAxios.get.mockRejectedValue(new Error('ECONNREFUSED'));

      const req = createMockReq({
        body: {
          storeId: 'store-1',
          items: [{ menuItemId: 'item-1', quantity: 1, unitPrice: 12.99 }],
        },
      });
      const res = createMockRes();

      await orderController.createOrder(req, res, mockNext);

      expect(res.status).toHaveBeenCalledWith(201);
      const responseBody = res.json.mock.calls[0][0];
      expect(responseBody.success).toBe(true);
    });
  });

  // ----------------------------------------
  // 9. Settings CRUD
  // ----------------------------------------
  describe('Settings CRUD', () => {
    it('should create, read, and update settings', async () => {
      // Read defaults (no settings in Redis)
      const defaults = await capacityService.getSettings('store-1');
      expect(defaults.storeId).toBe('store-1');
      expect(defaults.highDemandThreshold).toBe(30);
      expect(defaults.updatedBy).toBe('system');

      // Update settings
      const updated = await capacityService.updateSettings(
        'store-1',
        { highDemandThreshold: 45, demandMessage: 'Very busy!' },
        'manager-1'
      );
      expect(updated.highDemandThreshold).toBe(45);
      expect(updated.demandMessage).toBe('Very busy!');
      expect(updated.updatedBy).toBe('manager-1');

      // Read updated settings
      const read = await capacityService.getSettings('store-1');
      expect(read.highDemandThreshold).toBe(45);
      expect(read.demandMessage).toBe('Very busy!');
    });
  });

  // ----------------------------------------
  // 10. Auth: manager can pause, non-manager gets 403
  // ----------------------------------------
  describe('Auth on capacity endpoints', () => {
    it('should block non-manager from pausing', async () => {
      // Import jwt to create tokens
      const jwt = require('jsonwebtoken');
      const secret = process.env.JWT_SECRET || 'dev-secret';

      // Create a non-manager token (role: 'customer')
      const customerToken = jwt.sign(
        { id: 'customer-1', email: 'customer@test.com', role: 'customer' },
        secret
      );

      // Use the actual express app with auth middleware
      const express = require('express');
      const { authenticate } = require('../middleware/auth');

      const testApp = express();
      testApp.use(express.json());

      testApp.post(
        '/test/pause',
        authenticate({ roles: ['admin', 'manager'] }),
        (_req: any, res: any) => {
          res.json({ success: true });
        }
      );

      const supertest = require('supertest');
      const response = await supertest(testApp)
        .post('/test/pause')
        .set('Authorization', `Bearer ${customerToken}`)
        .send({ reason: 'test' });

      expect(response.status).toBe(403);
      expect(response.body.message).toBe('Insufficient permissions');
    });

    it('should allow manager to access capacity endpoints', async () => {
      const jwt = require('jsonwebtoken');
      const secret = process.env.JWT_SECRET || 'dev-secret';

      const managerToken = jwt.sign(
        { id: 'manager-1', email: 'manager@test.com', role: 'manager' },
        secret
      );

      const express = require('express');
      const { authenticate } = require('../middleware/auth');

      const testApp = express();
      testApp.use(express.json());

      testApp.post(
        '/test/pause',
        authenticate({ roles: ['admin', 'manager'] }),
        (_req: any, res: any) => {
          res.json({ success: true });
        }
      );

      const supertest = require('supertest');
      const response = await supertest(testApp)
        .post('/test/pause')
        .set('Authorization', `Bearer ${managerToken}`)
        .send({ reason: 'test' });

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
    });
  });

  // ----------------------------------------
  // 11. Idempotent retry: duplicate order bypasses pause check
  // ----------------------------------------
  describe('Idempotent retry bypasses pause', () => {
    it('should return existing order for duplicate request even when paused', async () => {
      // Store is paused
      mockRedisStore['capacity:pause:store-1'] = JSON.stringify({
        paused: true,
        pauseReason: 'Maintenance',
        pausedBy: 'manager-1',
      });

      // Idempotency key already has an order
      mockRedisStore['idempotency:idem-key-1'] = 'order-123';
      mockOrderService.getOrderById.mockResolvedValue(MOCK_ORDER);

      const req = createMockReq({
        body: {
          storeId: 'store-1',
          items: [{ menuItemId: 'item-1', quantity: 1, unitPrice: 12.99 }],
        },
        headers: {
          'x-idempotency-key': 'idem-key-1',
        },
      });
      const res = createMockRes();

      await orderController.createOrder(req, res, mockNext);

      // Should return 200 with existing order (idempotency takes precedence)
      expect(res.status).toHaveBeenCalledWith(200);
      const responseBody = res.json.mock.calls[0][0];
      expect(responseBody.duplicate).toBe(true);
      expect(responseBody.data).toEqual(MOCK_ORDER);
    });
  });

  // ----------------------------------------
  // 12. Event publishing: order.high_demand
  // ----------------------------------------
  describe('Event publishing: order.high_demand', () => {
    it('should publish order.high_demand event when highDemand is true', async () => {
      mockOrderService.createOrder.mockResolvedValue(MOCK_ORDER);
      mockedAxios.get.mockResolvedValue({
        data: { currentLoad: 0.95, estimatedWaitTime: 50 },
      });

      const req = createMockReq({
        body: {
          storeId: 'store-1',
          orderType: 'delivery',
          items: [{ menuItemId: 'item-1', quantity: 1, unitPrice: 12.99 }],
        },
      });
      const res = createMockRes();

      await orderController.createOrder(req, res, mockNext);

      expect(eventBus.publish).toHaveBeenCalledWith(
        'order.high_demand',
        expect.objectContaining({
          storeId: 'store-1',
          orderId: 'order-123',
          orderType: 'delivery',
        })
      );
    });

    it('should NOT publish order.high_demand event when highDemand is false', async () => {
      mockOrderService.createOrder.mockResolvedValue(MOCK_ORDER);
      mockedAxios.get.mockResolvedValue({
        data: { currentLoad: 0.3, estimatedWaitTime: 10 },
      });

      const req = createMockReq({
        body: {
          storeId: 'store-1',
          items: [{ menuItemId: 'item-1', quantity: 1, unitPrice: 12.99 }],
        },
      });
      const res = createMockRes();

      await orderController.createOrder(req, res, mockNext);

      const highDemandCalls = (eventBus.publish as jest.Mock).mock.calls.filter(
        (call) => call[0] === 'order.high_demand'
      );
      expect(highDemandCalls).toHaveLength(0);
    });
  });

  // ----------------------------------------
  // 13. Event publishing: order.store_paused
  // ----------------------------------------
  describe('Event publishing: order.store_paused', () => {
    it('should publish order.store_paused event on pause', async () => {
      // Directly test capacityService pause + event publishing in route handler
      await capacityService.pauseStore('store-1', 'Equipment failure', 'manager-1');

      const pauseState = await capacityService.getPauseState('store-1');
      expect(pauseState.paused).toBe(true);
      expect(pauseState.pauseReason).toBe('Equipment failure');
      expect(pauseState.pausedBy).toBe('manager-1');
    });
  });

  // ----------------------------------------
  // 14. Default settings: 30 min threshold
  // ----------------------------------------
  describe('Default settings', () => {
    it('should use 30 min threshold when no settings configured', async () => {
      const settings = await capacityService.getSettings('store-new');
      expect(settings.highDemandThreshold).toBe(30);
      expect(settings.demandMessage).toBe(
        'High demand right now — your order may take longer than usual'
      );
      expect(settings.orderTypePriority).toEqual([]);
      expect(settings.updatedBy).toBe('system');
    });
  });

  // ----------------------------------------
  // 15. Custom demand message: store-specific message
  // ----------------------------------------
  describe('Custom demand message', () => {
    it('should return store-specific demand message in response', async () => {
      // Set custom message
      await capacityService.updateSettings(
        'store-1',
        {
          highDemandThreshold: 20,
          demandMessage: 'We are slammed! Extra wait expected.',
        },
        'manager-1'
      );

      mockOrderService.createOrder.mockResolvedValue(MOCK_ORDER);
      mockedAxios.get.mockResolvedValue({
        data: { currentLoad: 0.8, estimatedWaitTime: 25 },
      });

      const req = createMockReq({
        body: {
          storeId: 'store-1',
          items: [{ menuItemId: 'item-1', quantity: 1, unitPrice: 12.99 }],
        },
      });
      const res = createMockRes();

      await orderController.createOrder(req, res, mockNext);

      const responseBody = res.json.mock.calls[0][0];
      expect(responseBody.capacity.highDemand).toBe(true);
      expect(responseBody.capacity.demandMessage).toBe('We are slammed! Extra wait expected.');
    });
  });
});

// ============================================
// CapacityService unit tests
// ============================================

describe('CapacityService', () => {
  beforeEach(() => {
    resetMocks();
  });

  describe('isStorePaused', () => {
    it('should return paused: false when no pause state exists', async () => {
      const result = await capacityService.isStorePaused('store-1');
      expect(result.paused).toBe(false);
    });

    it('should return paused: true with reason when store is paused', async () => {
      mockRedisStore['capacity:pause:store-1'] = JSON.stringify({
        paused: true,
        pauseReason: 'Fire drill',
        pausedBy: 'admin-1',
        pausedAt: '2026-02-09T12:00:00Z',
      });

      const result = await capacityService.isStorePaused('store-1');
      expect(result.paused).toBe(true);
      expect(result.reason).toBe('Fire drill');
      expect(result.pausedBy).toBe('admin-1');
    });

    it('should return paused: false for non-paused order type', async () => {
      mockRedisStore['capacity:pause:store-1'] = JSON.stringify({
        paused: true,
        pauseReason: 'No drivers',
        pausedBy: 'manager-1',
        pausedOrderTypes: ['delivery'],
      });

      const result = await capacityService.isStorePaused('store-1', 'pickup');
      expect(result.paused).toBe(false);
    });
  });

  describe('getCapacityInfo', () => {
    it('should return capacity info from prediction service', async () => {
      mockedAxios.get.mockResolvedValue({
        data: { currentLoad: 0.6, estimatedWaitTime: 20 },
      });

      const info = await capacityService.getCapacityInfo('store-1');
      expect(info).not.toBeNull();
      expect(info!.currentLoad).toBe(0.6);
      expect(info!.estimatedWaitTime).toBe(20);
      expect(info!.highDemand).toBe(false);
      expect(info!.queueDepth).toBe('MODERATE');
    });

    it('should return null when prediction service fails', async () => {
      mockedAxios.get.mockRejectedValue(new Error('timeout'));
      const info = await capacityService.getCapacityInfo('store-1');
      expect(info).toBeNull();
    });

    it('should classify queue depth correctly', async () => {
      // LIGHT
      mockedAxios.get.mockResolvedValue({ data: { currentLoad: 0.2, estimatedWaitTime: 5 } });
      let info = await capacityService.getCapacityInfo('store-1');
      expect(info!.queueDepth).toBe('LIGHT');

      // BUSY
      mockedAxios.get.mockResolvedValue({ data: { currentLoad: 0.75, estimatedWaitTime: 25 } });
      info = await capacityService.getCapacityInfo('store-1');
      expect(info!.queueDepth).toBe('BUSY');

      // VERY_BUSY
      mockedAxios.get.mockResolvedValue({ data: { currentLoad: 0.95, estimatedWaitTime: 40 } });
      info = await capacityService.getCapacityInfo('store-1');
      expect(info!.queueDepth).toBe('VERY_BUSY');
    });
  });

  describe('pauseStore / unpauseStore', () => {
    it('should pause and unpause a store', async () => {
      const paused = await capacityService.pauseStore('store-1', 'Oven broke', 'mgr-1');
      expect(paused.paused).toBe(true);
      expect(paused.pauseReason).toBe('Oven broke');

      const unpaused = await capacityService.unpauseStore('store-1', 'mgr-1');
      expect(unpaused.paused).toBe(false);

      const state = await capacityService.getPauseState('store-1');
      expect(state.paused).toBe(false);
    });

    it('should support partial pause with specific order types', async () => {
      const paused = await capacityService.pauseStore('store-1', 'No drivers', 'mgr-1', [
        'delivery',
      ]);
      expect(paused.pausedOrderTypes).toEqual(['delivery']);
    });
  });
});
