/**
 * POS Webhook Controller Tests
 *
 * Tests for:
 * - Square HMAC-SHA256 signature verification
 * - Idempotency via Redis
 * - Status mapping and order updates
 * - Error handling (always returns 200)
 * - Unsupported provider rejection
 */

const crypto = require('crypto');

// ============================================
// Mock setup (must be before imports)
// ============================================

jest.mock('../../utils/logger', () => ({
  default: { info: jest.fn(), error: jest.fn(), warn: jest.fn() },
  __esModule: true,
}));

const mockRedis = {
  exists: jest.fn(),
  setEx: jest.fn(),
};
jest.mock('../../utils/redis', () => ({
  getRedis: jest.fn(() => mockRedis),
}));

const mockOrderService = {
  getOrderByPosOrderId: jest.fn(),
  updateOrderStatus: jest.fn().mockResolvedValue(undefined),
};
jest.mock('../../services/orderService', () => ({
  default: mockOrderService,
  __esModule: true,
}));

jest.mock('../../events/eventBus', () => ({
  eventBus: { publish: jest.fn().mockResolvedValue(undefined) },
}));

// Mock the adapter factory - register a mock 'square' adapter
const mockHandleCallback = jest.fn();
const mockAdapter = {
  pushOrder: jest.fn(),
  testConnection: jest.fn(),
  getMenu: jest.fn(),
  handleCallback: mockHandleCallback,
};

jest.mock('../../pos/posAdapterFactory', () => {
  const { PosProviderNotSupportedError } = require('../../pos/types');
  return {
    getAdapter: jest.fn((provider) => {
      if (provider === 'square') return mockAdapter;
      throw new PosProviderNotSupportedError(provider);
    }),
  };
});

// ============================================
// Helpers
// ============================================

function createMockReq(body, provider = 'square', headers = {}) {
  const rawBody = Buffer.from(JSON.stringify(body));
  return {
    body: rawBody,
    params: { provider },
    headers: {
      'content-type': 'application/json',
      ...headers,
    },
  };
}

function createMockRes() {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
}

function computeSquareSignature(rawBody, signatureKey, notificationUrl) {
  const payload = notificationUrl + rawBody;
  return crypto.createHmac('sha256', signatureKey).update(payload).digest('base64');
}

// ============================================
// Tests
// ============================================

describe('POS Webhook Controller', () => {
  const posWebhookController = require('../../pos/posWebhookController').default;
  const { eventBus } = require('../../events/eventBus');

  beforeEach(() => {
    jest.clearAllMocks();
    mockRedis.exists.mockResolvedValue(0);
    mockRedis.setEx.mockResolvedValue('OK');
    delete process.env.POS_SQUARE_WEBHOOK_SIGNATURE_KEY;
    delete process.env.POS_SQUARE_WEBHOOK_URL;
    process.env.NODE_ENV = 'development';
  });

  // ============================================
  // Provider Validation
  // ============================================
  describe('Provider Validation', () => {
    it('should reject unsupported POS providers with 400', async () => {
      const body = { event_id: 'evt_1', type: 'order.updated' };
      const req = createMockReq(body, 'unsupported_provider');
      const res = createMockRes();

      await posWebhookController.handleWebhook(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ error: expect.stringContaining('Unsupported POS provider') })
      );
    });

    it('should accept Square as a supported provider', async () => {
      const body = { event_id: 'evt_1', type: 'order.updated' };
      const req = createMockReq(body, 'square');
      const res = createMockRes();

      mockHandleCallback.mockResolvedValue(null);

      await posWebhookController.handleWebhook(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
    });
  });

  // ============================================
  // Signature Verification
  // ============================================
  describe('Square Signature Verification', () => {
    it('should skip verification in development when key is not set', async () => {
      const body = { event_id: 'evt_dev_1', type: 'order.updated' };
      const req = createMockReq(body, 'square');
      const res = createMockRes();

      mockHandleCallback.mockResolvedValue(null);

      await posWebhookController.handleWebhook(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('should reject in staging when signature key is not configured', async () => {
      process.env.NODE_ENV = 'staging';

      const body = { event_id: 'evt_staging_1', type: 'order.updated' };
      const req = createMockReq(body, 'square');
      const res = createMockRes();

      await posWebhookController.handleWebhook(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ error: 'Webhook signature verification not configured' })
      );
    });

    it('should reject in production when signature key is not configured', async () => {
      process.env.NODE_ENV = 'production';

      const body = { event_id: 'evt_prod_1', type: 'order.updated' };
      const req = createMockReq(body, 'square');
      const res = createMockRes();

      await posWebhookController.handleWebhook(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ error: 'Webhook signature verification not configured' })
      );
    });

    it('should reject when signature header is missing but key is configured', async () => {
      process.env.POS_SQUARE_WEBHOOK_SIGNATURE_KEY = 'test_key_123';

      const body = { event_id: 'evt_nosig_1', type: 'order.updated' };
      const req = createMockReq(body, 'square');
      const res = createMockRes();

      await posWebhookController.handleWebhook(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ error: 'Missing webhook signature' })
      );
    });

    it('should reject when signature is invalid', async () => {
      process.env.POS_SQUARE_WEBHOOK_SIGNATURE_KEY = 'test_key_123';
      process.env.POS_SQUARE_WEBHOOK_URL = 'https://api.marcos.app/api/v1/pos/webhooks/square';

      const body = { event_id: 'evt_badsig_1', type: 'order.updated' };
      const req = createMockReq(body, 'square', {
        'x-square-hmacsha256-signature': 'invalid_signature_base64==',
      });
      const res = createMockRes();

      await posWebhookController.handleWebhook(req, res);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ error: 'Invalid webhook signature' })
      );
    });

    it('should accept when signature is valid', async () => {
      const signatureKey = 'test_webhook_signature_key';
      const notificationUrl = 'https://api.marcos.app/api/v1/pos/webhooks/square';

      process.env.POS_SQUARE_WEBHOOK_SIGNATURE_KEY = signatureKey;
      process.env.POS_SQUARE_WEBHOOK_URL = notificationUrl;

      const body = { event_id: 'evt_valid_1', type: 'order.updated' };
      const rawBodyStr = JSON.stringify(body);
      const validSignature = computeSquareSignature(rawBodyStr, signatureKey, notificationUrl);

      const req = {
        body: Buffer.from(rawBodyStr),
        params: { provider: 'square' },
        headers: {
          'content-type': 'application/json',
          'x-square-hmacsha256-signature': validSignature,
        },
      };
      const res = createMockRes();

      mockHandleCallback.mockResolvedValue(null);

      await posWebhookController.handleWebhook(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
    });
  });

  // ============================================
  // Payload Parsing
  // ============================================
  describe('Payload Parsing', () => {
    it('should reject invalid JSON payload', async () => {
      const req = {
        body: Buffer.from('not valid json{{{'),
        params: { provider: 'square' },
        headers: { 'content-type': 'application/json' },
      };
      const res = createMockRes();

      await posWebhookController.handleWebhook(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ error: 'Invalid JSON payload' })
      );
    });

    it('should return 200 when event ID is missing', async () => {
      const body = { type: 'order.updated' }; // no event_id or id
      const req = createMockReq(body, 'square');
      const res = createMockRes();

      await posWebhookController.handleWebhook(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ received: true, error: 'Missing event ID' })
      );
    });
  });

  // ============================================
  // Idempotency
  // ============================================
  describe('Idempotency', () => {
    it('should skip already-processed events', async () => {
      mockRedis.exists.mockResolvedValue(1); // already processed

      const body = { event_id: 'evt_dup_1', type: 'order.updated' };
      const req = createMockReq(body, 'square');
      const res = createMockRes();

      await posWebhookController.handleWebhook(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ received: true, duplicate: true });
      expect(mockHandleCallback).not.toHaveBeenCalled();
    });

    it('should mark events as processed after successful handling', async () => {
      const body = { event_id: 'evt_mark_1', type: 'order.updated' };
      const req = createMockReq(body, 'square');
      const res = createMockRes();

      mockHandleCallback.mockResolvedValue({
        posOrderId: 'sq_order_1',
        status: 'preparing',
        timestamp: '2026-02-09T10:00:00Z',
        metadata: {},
      });
      mockOrderService.getOrderByPosOrderId.mockResolvedValue({
        id: 'order_123',
        store_id: 's1',
      });

      await posWebhookController.handleWebhook(req, res);

      expect(mockRedis.setEx).toHaveBeenCalledWith(
        'pos:webhook:processed:evt_mark_1',
        86400,
        expect.any(String)
      );
    });

    it('should use payload.id as fallback event ID', async () => {
      mockRedis.exists.mockResolvedValue(1); // already processed

      const body = { id: 'fallback_id_1', type: 'order.updated' }; // id instead of event_id
      const req = createMockReq(body, 'square');
      const res = createMockRes();

      await posWebhookController.handleWebhook(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ received: true, duplicate: true });
    });
  });

  // ============================================
  // Webhook Processing
  // ============================================
  describe('Webhook Processing', () => {
    it('should handle callback that produces no status update', async () => {
      const body = { event_id: 'evt_no_update_1', type: 'some.other.event' };
      const req = createMockReq(body, 'square');
      const res = createMockRes();

      mockHandleCallback.mockResolvedValue(null);

      await posWebhookController.handleWebhook(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ received: true, processed: false });
      expect(mockOrderService.updateOrderStatus).not.toHaveBeenCalled();
    });

    it('should handle order not found for POS order ID', async () => {
      const body = { event_id: 'evt_no_order_1', type: 'order.updated' };
      const req = createMockReq(body, 'square');
      const res = createMockRes();

      mockHandleCallback.mockResolvedValue({
        posOrderId: 'sq_missing_order',
        status: 'preparing',
        timestamp: '2026-02-09T10:00:00Z',
      });
      mockOrderService.getOrderByPosOrderId.mockResolvedValue(null);

      await posWebhookController.handleWebhook(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ received: true, error: 'Order not found' })
      );
    });

    it('should update order status and publish event on success', async () => {
      const body = { event_id: 'evt_success_1', type: 'order.updated' };
      const req = createMockReq(body, 'square');
      const res = createMockRes();

      mockHandleCallback.mockResolvedValue({
        posOrderId: 'sq_order_99',
        status: 'preparing',
        timestamp: '2026-02-09T10:00:00Z',
        metadata: { squareOrderId: 'sq_order_99' },
      });
      mockOrderService.getOrderByPosOrderId.mockResolvedValue({
        id: 'order_abc',
        store_id: 's1',
      });

      await posWebhookController.handleWebhook(req, res);

      // Verify order status update
      expect(mockOrderService.updateOrderStatus).toHaveBeenCalledWith('order_abc', 'preparing', {
        posStatus: 'preparing',
        posStatusUpdatedAt: '2026-02-09T10:00:00Z',
      });

      // Verify event published
      expect(eventBus.publish).toHaveBeenCalledWith('pos.status.updated', {
        orderId: 'order_abc',
        posOrderId: 'sq_order_99',
        posProvider: 'square',
        status: 'preparing',
        timestamp: '2026-02-09T10:00:00Z',
        metadata: { squareOrderId: 'sq_order_99' },
      });

      // Verify response
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ received: true, eventId: 'evt_success_1' });
    });

    it('should return 200 even when processing throws', async () => {
      const body = { event_id: 'evt_error_1', type: 'order.updated' };
      const req = createMockReq(body, 'square');
      const res = createMockRes();

      mockHandleCallback.mockRejectedValue(new Error('Square API timeout'));

      await posWebhookController.handleWebhook(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          received: true,
          error: 'Processing error logged',
          eventId: 'evt_error_1',
        })
      );
    });
  });
});
