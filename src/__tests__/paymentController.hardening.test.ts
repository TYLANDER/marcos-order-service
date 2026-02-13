/**
 * Payment Controller Hardening Tests
 *
 * Tests for:
 * 1. getStripe() lazy initialization (missing key, caching behavior)
 * 2. Amount validation edge cases (NaN, Infinity, negative, string, boundary)
 */

// ── Mocks must be hoisted before any imports ──

const mockStripe = {
  paymentIntents: {
    create: jest.fn(),
    confirm: jest.fn(),
    retrieve: jest.fn(),
  },
  paymentMethods: {
    attach: jest.fn(),
    list: jest.fn(),
  },
  customers: {
    create: jest.fn(),
    list: jest.fn(),
  },
};

const MockStripeConstructor = jest.fn().mockImplementation(() => mockStripe);

jest.mock('stripe', () => MockStripeConstructor);

jest.mock('../utils/redis', () => ({
  getRedis: jest.fn().mockReturnValue({
    setEx: jest.fn().mockResolvedValue('OK'),
    get: jest.fn().mockResolvedValue(null),
    exists: jest.fn().mockResolvedValue(false),
  }),
}));

jest.mock('../utils/logger', () => ({
  info: jest.fn(),
  error: jest.fn(),
  warn: jest.fn(),
  default: {
    info: jest.fn(),
    error: jest.fn(),
    warn: jest.fn(),
  },
}));

import { Request, Response, NextFunction } from 'express';

// Helper to build mock req/res/next
function createMocks(body: Record<string, unknown> = {}) {
  const req = {
    body,
    params: {},
    query: {},
    headers: {},
  } as unknown as Request;

  const res = {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
  } as unknown as Response;

  const next = jest.fn() as NextFunction;

  return { req, res, next };
}

// ── Tests ──

describe('getStripe() lazy initialization', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // Reset the cached _stripe instance by re-requiring the module
    jest.resetModules();
  });

  it('should throw when STRIPE_SECRET_KEY is not set', async () => {
    delete process.env.STRIPE_SECRET_KEY;

    // Re-require after resetting modules so _stripe is null
    jest.mock('stripe', () => MockStripeConstructor);
    jest.mock('../utils/redis', () => ({
      getRedis: jest.fn().mockReturnValue({
        setEx: jest.fn().mockResolvedValue('OK'),
        get: jest.fn().mockResolvedValue(null),
      }),
    }));
    jest.mock('../utils/logger', () => ({
      info: jest.fn(),
      error: jest.fn(),
      warn: jest.fn(),
      default: { info: jest.fn(), error: jest.fn(), warn: jest.fn() },
    }));

    const { default: controller } = require('../controllers/paymentController');
    const { req, res, next } = createMocks({ amount: 10 });

    await controller.createPaymentIntent(req, res, next);

    // The error from getStripe() is caught by the try/catch and passed to next()
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining('STRIPE_SECRET_KEY is not configured'),
      })
    );
  });

  it('should initialize Stripe only once (lazy singleton)', async () => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_lazy_init';
    MockStripeConstructor.mockClear();

    jest.mock('stripe', () => MockStripeConstructor);
    jest.mock('../utils/redis', () => ({
      getRedis: jest.fn().mockReturnValue({
        setEx: jest.fn().mockResolvedValue('OK'),
        get: jest.fn().mockResolvedValue(null),
      }),
    }));
    jest.mock('../utils/logger', () => ({
      info: jest.fn(),
      error: jest.fn(),
      warn: jest.fn(),
      default: { info: jest.fn(), error: jest.fn(), warn: jest.fn() },
    }));

    const { default: controller } = require('../controllers/paymentController');

    mockStripe.paymentIntents.create.mockResolvedValue({
      id: 'pi_1',
      client_secret: 'secret_1',
      status: 'requires_payment_method',
      amount: 1000,
      currency: 'usd',
    });

    // Call createPaymentIntent twice
    const call1 = createMocks({ amount: 10 });
    await controller.createPaymentIntent(call1.req, call1.res, call1.next);

    const call2 = createMocks({ amount: 20 });
    await controller.createPaymentIntent(call2.req, call2.res, call2.next);

    // Stripe constructor should only be called once
    expect(MockStripeConstructor).toHaveBeenCalledTimes(1);
    expect(MockStripeConstructor).toHaveBeenCalledWith('sk_test_lazy_init');
  });

  it('should use the STRIPE_SECRET_KEY from environment', async () => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_specific_key_abc';
    MockStripeConstructor.mockClear();

    jest.mock('stripe', () => MockStripeConstructor);
    jest.mock('../utils/redis', () => ({
      getRedis: jest.fn().mockReturnValue({
        setEx: jest.fn().mockResolvedValue('OK'),
        get: jest.fn().mockResolvedValue(null),
      }),
    }));
    jest.mock('../utils/logger', () => ({
      info: jest.fn(),
      error: jest.fn(),
      warn: jest.fn(),
      default: { info: jest.fn(), error: jest.fn(), warn: jest.fn() },
    }));

    const { default: controller } = require('../controllers/paymentController');

    mockStripe.paymentIntents.create.mockResolvedValue({
      id: 'pi_1',
      client_secret: 'secret_1',
      status: 'requires_payment_method',
      amount: 500,
      currency: 'usd',
    });

    const { req, res, next } = createMocks({ amount: 5 });
    await controller.createPaymentIntent(req, res, next);

    expect(MockStripeConstructor).toHaveBeenCalledWith('sk_test_specific_key_abc');
  });
});

describe('Amount validation edge cases', () => {
  let controller: typeof import('../controllers/paymentController').default;

  beforeAll(() => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_amount_validation';
    // Use the already-loaded module since mocks are in place
    controller = require('../controllers/paymentController').default;
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  // ── typeof checks ──

  it('should reject string amount', async () => {
    const { req, res, next } = createMocks({ amount: '10.00' });

    await controller.createPaymentIntent(req, res, next);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error: 'Invalid amount',
      code: 'INVALID_AMOUNT',
    });
  });

  it('should reject boolean amount', async () => {
    const { req, res, next } = createMocks({ amount: true });

    await controller.createPaymentIntent(req, res, next);

    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('should reject null amount', async () => {
    const { req, res, next } = createMocks({ amount: null });

    await controller.createPaymentIntent(req, res, next);

    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('should reject undefined amount', async () => {
    const { req, res, next } = createMocks({});

    await controller.createPaymentIntent(req, res, next);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error: 'Invalid amount',
      code: 'INVALID_AMOUNT',
    });
  });

  it('should reject object amount', async () => {
    const { req, res, next } = createMocks({ amount: { value: 10 } });

    await controller.createPaymentIntent(req, res, next);

    expect(res.status).toHaveBeenCalledWith(400);
  });

  it('should reject array amount', async () => {
    const { req, res, next } = createMocks({ amount: [10] });

    await controller.createPaymentIntent(req, res, next);

    expect(res.status).toHaveBeenCalledWith(400);
  });

  // ── Number.isFinite checks ──

  it('should reject NaN amount', async () => {
    const { req, res, next } = createMocks({ amount: NaN });

    await controller.createPaymentIntent(req, res, next);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error: 'Invalid amount',
      code: 'INVALID_AMOUNT',
    });
  });

  it('should reject Infinity amount', async () => {
    const { req, res, next } = createMocks({ amount: Infinity });

    await controller.createPaymentIntent(req, res, next);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error: 'Invalid amount',
      code: 'INVALID_AMOUNT',
    });
  });

  it('should reject -Infinity amount', async () => {
    const { req, res, next } = createMocks({ amount: -Infinity });

    await controller.createPaymentIntent(req, res, next);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error: 'Amount must be at least $0.50',
      code: 'INVALID_AMOUNT',
    });
  });

  // ── Minimum amount boundary ($0.50) ──

  it('should reject negative amount', async () => {
    const { req, res, next } = createMocks({ amount: -5.0 });

    await controller.createPaymentIntent(req, res, next);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error: 'Amount must be at least $0.50',
      code: 'INVALID_AMOUNT',
    });
  });

  it('should reject zero amount', async () => {
    const { req, res, next } = createMocks({ amount: 0 });

    await controller.createPaymentIntent(req, res, next);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error: 'Amount must be at least $0.50',
      code: 'INVALID_AMOUNT',
    });
  });

  it('should reject amount just below $0.50 (0.49)', async () => {
    const { req, res, next } = createMocks({ amount: 0.49 });

    await controller.createPaymentIntent(req, res, next);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error: 'Amount must be at least $0.50',
      code: 'INVALID_AMOUNT',
    });
  });

  it('should accept exactly $0.50 (minimum)', async () => {
    mockStripe.paymentIntents.create.mockResolvedValue({
      id: 'pi_min',
      client_secret: 'secret_min',
      status: 'requires_payment_method',
      amount: 50,
      currency: 'usd',
    });

    const { req, res, next } = createMocks({ amount: 0.5 });

    await controller.createPaymentIntent(req, res, next);

    expect(res.status).toHaveBeenCalledWith(201);
    expect(mockStripe.paymentIntents.create).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 50 })
    );
  });

  it('should accept amount just above $0.50 (0.51)', async () => {
    mockStripe.paymentIntents.create.mockResolvedValue({
      id: 'pi_above_min',
      client_secret: 'secret_above',
      status: 'requires_payment_method',
      amount: 51,
      currency: 'usd',
    });

    const { req, res, next } = createMocks({ amount: 0.51 });

    await controller.createPaymentIntent(req, res, next);

    expect(res.status).toHaveBeenCalledWith(201);
    expect(mockStripe.paymentIntents.create).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 51 })
    );
  });

  // ── Very small positive (but below threshold) ──

  it('should reject very small positive amount (0.01)', async () => {
    const { req, res, next } = createMocks({ amount: 0.01 });

    await controller.createPaymentIntent(req, res, next);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error: 'Amount must be at least $0.50',
      code: 'INVALID_AMOUNT',
    });
  });

  // ── Valid amounts ──

  it('should accept a normal dollar amount and convert to cents', async () => {
    mockStripe.paymentIntents.create.mockResolvedValue({
      id: 'pi_normal',
      client_secret: 'secret_normal',
      status: 'requires_payment_method',
      amount: 1599,
      currency: 'usd',
    });

    const { req, res, next } = createMocks({ amount: 15.99 });

    await controller.createPaymentIntent(req, res, next);

    expect(res.status).toHaveBeenCalledWith(201);
    expect(mockStripe.paymentIntents.create).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 1599 })
    );
  });

  it('should round cent conversion correctly for amounts like 19.999', async () => {
    mockStripe.paymentIntents.create.mockResolvedValue({
      id: 'pi_round',
      client_secret: 'secret_round',
      status: 'requires_payment_method',
      amount: 2000,
      currency: 'usd',
    });

    const { req, res, next } = createMocks({ amount: 19.999 });

    await controller.createPaymentIntent(req, res, next);

    // Math.round(19.999 * 100) = Math.round(1999.9) = 2000
    expect(mockStripe.paymentIntents.create).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 2000 })
    );
  });
});
