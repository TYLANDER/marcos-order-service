/**
 * Stripe Webhook Controller Tests
 *
 * Tests for webhook signature verification, idempotency via Redis,
 * and event processing for payment lifecycle events.
 */

// Set env var before requiring controller (getStripe() checks this)
process.env.STRIPE_SECRET_KEY = 'sk_test_fake_key_for_testing';

// ============================================
// Mock setup (must be before imports)
// ============================================

const mockConstructEvent = jest.fn();
const mockStripeInstance = {
  webhooks: { constructEvent: mockConstructEvent },
  paymentIntents: { create: jest.fn(), confirm: jest.fn(), retrieve: jest.fn() },
};

jest.mock('stripe', () => {
  return jest.fn().mockImplementation(() => mockStripeInstance);
});

jest.mock('../utils/logger', () => ({
  default: { info: jest.fn(), error: jest.fn(), warn: jest.fn() },
  __esModule: true,
}));

const mockRedis = {
  exists: jest.fn(),
  setEx: jest.fn(),
  get: jest.fn(),
};
jest.mock('../utils/redis', () => ({
  getRedis: jest.fn(() => mockRedis),
}));

jest.mock('../services/orderService', () => ({
  default: {
    updateOrderStatus: jest.fn().mockResolvedValue({
      id: 'order_1',
      store_id: 's1',
      customer_id: 'c1',
      total_amount: 27.99,
    }),
    recordPayment: jest.fn().mockResolvedValue(undefined),
    getOrderByPaymentIntent: jest.fn().mockResolvedValue(null),
    recordRefund: jest.fn().mockResolvedValue(undefined),
  },
  __esModule: true,
}));

jest.mock('../events/eventBus', () => ({
  eventBus: { publish: jest.fn().mockResolvedValue(undefined) },
}));

// ============================================
// Helpers
// ============================================

function createMockReq(body: unknown, sig = 'test_sig') {
  const rawBody = Buffer.from(JSON.stringify(body));
  return {
    body: rawBody,
    headers: { 'stripe-signature': sig },
  };
}

function createMockRes() {
  const res: any = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  res.send = jest.fn().mockReturnValue(res);
  return res;
}

function makeStripeEvent(type: string, data: Record<string, unknown>, id = 'evt_test_123') {
  return {
    id,
    type,
    data: { object: data },
    livemode: false,
    created: Math.floor(Date.now() / 1000),
  };
}

// ============================================
// Tests — default module load (no STRIPE_WEBHOOK_SECRET)
// ============================================

describe('Stripe Webhook Controller', () => {
  // Import once for tests that don't need to vary endpointSecret

  const stripeWebhookController = require('../controllers/stripeWebhookController').default;
  const orderService = require('../services/orderService').default;
  const { eventBus } = require('../events/eventBus');

  beforeEach(() => {
    jest.clearAllMocks();
    mockRedis.exists.mockResolvedValue(0);
    mockRedis.setEx.mockResolvedValue('OK');
  });

  // ============================================
  // Webhook Signature Verification
  // ============================================
  describe('Webhook Signature Verification', () => {
    it('should skip verification in development without STRIPE_WEBHOOK_SECRET', async () => {
      const originalEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = 'development';

      const event = makeStripeEvent('payment_intent.succeeded', {
        id: 'pi_test',
        metadata: { orderId: 'order_1' },
        amount: 2799,
        currency: 'usd',
        payment_method_types: ['card'],
      });

      const mockReq = createMockReq(event);
      const mockRes = createMockRes();

      await stripeWebhookController.handleWebhook(mockReq, mockRes);

      // Should NOT have called constructEvent (no signature verification)
      expect(mockConstructEvent).not.toHaveBeenCalled();
      // Should return 200 (processed successfully)
      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockRes.json).toHaveBeenCalledWith(expect.objectContaining({ received: true }));

      process.env.NODE_ENV = originalEnv;
    });

    it('should return 400 when signature verification fails', async () => {
      // We need a module loaded WITH endpointSecret set
      // Use jest.isolateModules to get a fresh import with the secret
      await new Promise<void>((resolve) => {
        jest.isolateModules(() => {
          process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_secret';
          const controller = require('../controllers/stripeWebhookController').default;

          const mockReq = createMockReq({ id: 'evt_bad' }, 'bad_sig');
          const mockRes = createMockRes();

          mockConstructEvent.mockImplementation(() => {
            throw new Error('Signature verification failed');
          });

          controller.handleWebhook(mockReq, mockRes).then(() => {
            expect(mockRes.status).toHaveBeenCalledWith(400);
            expect(mockRes.send).toHaveBeenCalledWith(expect.stringContaining('Webhook Error'));
            delete process.env.STRIPE_WEBHOOK_SECRET;
            resolve();
          });
        });
      });
    });

    it('should verify signature when STRIPE_WEBHOOK_SECRET is set', async () => {
      await new Promise<void>((resolve) => {
        jest.isolateModules(() => {
          process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_secret';
          const controller = require('../controllers/stripeWebhookController').default;

          const event = makeStripeEvent('payment_intent.succeeded', {
            id: 'pi_test',
            metadata: { orderId: 'order_1' },
            amount: 2799,
            currency: 'usd',
            payment_method_types: ['card'],
          });

          const rawBody = Buffer.from(JSON.stringify(event));
          const mockReq = { body: rawBody, headers: { 'stripe-signature': 'valid_sig' } };
          const mockRes = createMockRes();

          mockConstructEvent.mockReturnValue(event);

          controller.handleWebhook(mockReq, mockRes).then(() => {
            expect(mockConstructEvent).toHaveBeenCalledWith(
              rawBody,
              'valid_sig',
              'whsec_test_secret'
            );
            expect(mockRes.status).toHaveBeenCalledWith(200);
            delete process.env.STRIPE_WEBHOOK_SECRET;
            resolve();
          });
        });
      });
    });

    it('should reject webhooks in staging without STRIPE_WEBHOOK_SECRET', async () => {
      const originalEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = 'staging';

      const mockReq = createMockReq({ id: 'evt_test' });
      const mockRes = createMockRes();

      await stripeWebhookController.handleWebhook(mockReq, mockRes);

      expect(mockRes.status).toHaveBeenCalledWith(500);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          error: 'Webhook signature verification not configured',
        })
      );

      process.env.NODE_ENV = originalEnv;
    });

    it('should reject webhooks in production without STRIPE_WEBHOOK_SECRET', async () => {
      const originalEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = 'production';

      const mockReq = createMockReq({ id: 'evt_test' });
      const mockRes = createMockRes();

      await stripeWebhookController.handleWebhook(mockReq, mockRes);

      expect(mockRes.status).toHaveBeenCalledWith(500);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          error: 'Webhook signature verification not configured',
        })
      );

      process.env.NODE_ENV = originalEnv;
    });
  });

  // ============================================
  // Idempotency
  // ============================================
  describe('Idempotency', () => {
    beforeEach(() => {
      process.env.NODE_ENV = 'development';
    });

    it('should skip processing for already-processed events', async () => {
      mockRedis.exists.mockResolvedValue(1); // already processed

      const event = makeStripeEvent('payment_intent.succeeded', {
        id: 'pi_test',
        metadata: { orderId: 'order_1' },
        amount: 2799,
        currency: 'usd',
      });

      const mockReq = createMockReq(event);
      const mockRes = createMockRes();

      await stripeWebhookController.handleWebhook(mockReq, mockRes);

      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockRes.json).toHaveBeenCalledWith({
        received: true,
        duplicate: true,
      });
      // Should NOT have called orderService
      expect(orderService.updateOrderStatus).not.toHaveBeenCalled();
    });

    it('should mark events as processed after handling', async () => {
      mockRedis.exists.mockResolvedValue(0); // not yet processed

      const event = makeStripeEvent(
        'payment_intent.succeeded',
        {
          id: 'pi_test',
          metadata: { orderId: 'order_1' },
          amount: 2799,
          currency: 'usd',
          payment_method_types: ['card'],
        },
        'evt_mark_test'
      );

      const mockReq = createMockReq(event);
      const mockRes = createMockRes();

      await stripeWebhookController.handleWebhook(mockReq, mockRes);

      expect(mockRedis.setEx).toHaveBeenCalledWith(
        'stripe:webhook:processed:evt_mark_test',
        86400,
        expect.any(String)
      );
    });

    it('should handle events when Redis is unavailable', async () => {
      // Temporarily override getRedis to return null
      const redisModule = require('../utils/redis');
      redisModule.getRedis.mockReturnValue(null);

      const event = makeStripeEvent('payment_intent.succeeded', {
        id: 'pi_test',
        metadata: { orderId: 'order_1' },
        amount: 2799,
        currency: 'usd',
        payment_method_types: ['card'],
      });

      const mockReq = createMockReq(event);
      const mockRes = createMockRes();

      await stripeWebhookController.handleWebhook(mockReq, mockRes);

      // Should still process the event successfully
      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockRes.json).toHaveBeenCalledWith(expect.objectContaining({ received: true }));
      expect(orderService.updateOrderStatus).toHaveBeenCalled();

      // Restore to return the shared mockRedis object
      redisModule.getRedis.mockReturnValue(mockRedis);
    });
  });

  // ============================================
  // Event Processing
  // ============================================
  describe('Event Processing', () => {
    beforeEach(() => {
      process.env.NODE_ENV = 'development';
      mockRedis.exists.mockResolvedValue(0);
    });

    it('should handle payment_intent.succeeded', async () => {
      const event = makeStripeEvent('payment_intent.succeeded', {
        id: 'pi_success_123',
        metadata: { orderId: 'order_1' },
        amount: 2799,
        currency: 'usd',
        payment_method_types: ['card'],
      });

      const mockReq = createMockReq(event);
      const mockRes = createMockRes();

      await stripeWebhookController.handleWebhook(mockReq, mockRes);

      expect(orderService.updateOrderStatus).toHaveBeenCalledWith(
        'order_1',
        'confirmed',
        expect.objectContaining({
          paymentIntentId: 'pi_success_123',
          paymentStatus: 'paid',
          paidAmount: 27.99,
        })
      );
      expect(orderService.recordPayment).toHaveBeenCalledWith(
        'order_1',
        expect.objectContaining({
          paymentIntentId: 'pi_success_123',
          amount: 27.99,
          currency: 'usd',
          status: 'succeeded',
          method: 'card',
        })
      );
      expect(eventBus.publish).toHaveBeenCalledWith(
        'payment.succeeded',
        expect.objectContaining({
          orderId: 'order_1',
          paymentIntentId: 'pi_success_123',
          amount: 27.99,
        })
      );
      expect(eventBus.publish).toHaveBeenCalledWith(
        'order.confirmed',
        expect.objectContaining({
          orderId: 'order_1',
          storeId: 's1',
          customerId: 'c1',
          total: 27.99,
        })
      );
      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({ received: true, eventId: event.id })
      );
    });

    it('should handle payment_intent.payment_failed', async () => {
      const event = makeStripeEvent('payment_intent.payment_failed', {
        id: 'pi_fail_123',
        metadata: { orderId: 'order_1' },
        last_payment_error: { message: 'Your card was declined.' },
      });

      const mockReq = createMockReq(event);
      const mockRes = createMockRes();

      await stripeWebhookController.handleWebhook(mockReq, mockRes);

      expect(orderService.updateOrderStatus).toHaveBeenCalledWith(
        'order_1',
        'payment_failed',
        expect.objectContaining({
          paymentIntentId: 'pi_fail_123',
          paymentStatus: 'failed',
          failureReason: 'Your card was declined.',
        })
      );
      expect(eventBus.publish).toHaveBeenCalledWith(
        'payment.failed',
        expect.objectContaining({
          orderId: 'order_1',
          reason: 'Your card was declined.',
        })
      );
      expect(mockRes.status).toHaveBeenCalledWith(200);
    });

    it('should return 200 even when processing throws', async () => {
      orderService.updateOrderStatus.mockRejectedValueOnce(new Error('Database connection lost'));

      const event = makeStripeEvent('payment_intent.succeeded', {
        id: 'pi_error_123',
        metadata: { orderId: 'order_1' },
        amount: 2799,
        currency: 'usd',
        payment_method_types: ['card'],
      });

      const mockReq = createMockReq(event);
      const mockRes = createMockRes();

      await stripeWebhookController.handleWebhook(mockReq, mockRes);

      // Should still return 200 to prevent Stripe retries
      expect(mockRes.status).toHaveBeenCalledWith(200);
      expect(mockRes.json).toHaveBeenCalledWith(
        expect.objectContaining({
          received: true,
          error: 'Processing error logged',
        })
      );
    });
  });
});
