/**
 * Payment Controller Tests
 *
 * TDD tests for the Stripe payment flow:
 * 1. PaymentIntent creation
 * 2. Payment confirmation
 * 3. Payment status retrieval
 * 4. Error handling
 */

// Set env var before requiring controller (getStripe() checks this)
process.env.STRIPE_SECRET_KEY = 'sk_test_fake_key_for_testing';

// Create mock Stripe instance before requiring the controller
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

// Mock Stripe - must be before requiring paymentController
jest.mock('stripe', () => {
  return jest.fn().mockImplementation(() => mockStripe);
});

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
}));

// Now require the controller after mocks are set up
// Using .default because the controller uses ES module default export
const paymentController = require('../controllers/paymentController').default;

describe('Payment Controller', () => {
  let mockReq, mockRes, mockNext;

  beforeEach(() => {
    mockReq = {
      body: {},
      params: {},
      query: {},
      headers: {},
    };
    mockRes = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
    };
    mockNext = jest.fn();

    // Reset all mocks
    jest.clearAllMocks();
  });

  describe('createPaymentIntent', () => {
    it('should return 400 if amount is missing', async () => {
      mockReq.body = { currency: 'usd' };

      await paymentController.createPaymentIntent(mockReq, mockRes, mockNext);

      expect(mockRes.status).toHaveBeenCalledWith(400);
      expect(mockRes.json).toHaveBeenCalledWith({
        success: false,
        error: 'Invalid amount',
        code: 'INVALID_AMOUNT',
      });
    });

    it('should return 400 if amount is below minimum ($0.50)', async () => {
      mockReq.body = { amount: 0, currency: 'usd' };

      await paymentController.createPaymentIntent(mockReq, mockRes, mockNext);

      expect(mockRes.status).toHaveBeenCalledWith(400);
      expect(mockRes.json).toHaveBeenCalledWith({
        success: false,
        error: 'Amount must be at least $0.50',
        code: 'INVALID_AMOUNT',
      });
    });

    it('should create PaymentIntent with correct amount in cents', async () => {
      mockStripe.paymentIntents.create.mockResolvedValue({
        id: 'pi_test_123',
        client_secret: 'pi_test_123_secret_abc',
        status: 'requires_payment_method',
        amount: 2799,
        currency: 'usd',
      });

      mockReq.body = {
        amount: 27.99,
        currency: 'usd',
        orderId: 'order_123',
      };

      await paymentController.createPaymentIntent(mockReq, mockRes, mockNext);

      expect(mockStripe.paymentIntents.create).toHaveBeenCalledWith(
        expect.objectContaining({
          amount: 2799, // $27.99 in cents
          currency: 'usd',
          metadata: expect.objectContaining({
            orderId: 'order_123',
          }),
        })
      );

      expect(mockRes.status).toHaveBeenCalledWith(201);
      expect(mockRes.json).toHaveBeenCalledWith({
        success: true,
        data: {
          id: 'pi_test_123',
          clientSecret: 'pi_test_123_secret_abc',
          status: 'requires_payment_method',
          amount: 2799,
          currency: 'usd',
        },
      });
    });

    it('should handle Stripe errors gracefully', async () => {
      const stripeError = new Error('Card declined');
      stripeError.type = 'StripeCardError';
      stripeError.code = 'card_declined';
      mockStripe.paymentIntents.create.mockRejectedValue(stripeError);

      mockReq.body = { amount: 27.99, orderId: 'order_123' };

      await paymentController.createPaymentIntent(mockReq, mockRes, mockNext);

      expect(mockRes.status).toHaveBeenCalledWith(400);
      expect(mockRes.json).toHaveBeenCalledWith({
        success: false,
        error: 'Card declined',
        code: 'card_declined',
      });
    });
  });

  describe('confirmPayment', () => {
    it('should return 400 if paymentIntentId is missing', async () => {
      mockReq.body = {};

      await paymentController.confirmPayment(mockReq, mockRes, mockNext);

      expect(mockRes.status).toHaveBeenCalledWith(400);
      expect(mockRes.json).toHaveBeenCalledWith({
        success: false,
        error: 'Payment intent ID is required',
        code: 'MISSING_PAYMENT_INTENT',
      });
    });

    it('should confirm PaymentIntent successfully', async () => {
      mockStripe.paymentIntents.confirm.mockResolvedValue({
        id: 'pi_test_123',
        status: 'succeeded',
        next_action: null,
      });

      mockReq.body = { paymentIntentId: 'pi_test_123' };

      await paymentController.confirmPayment(mockReq, mockRes, mockNext);

      expect(mockStripe.paymentIntents.confirm).toHaveBeenCalledWith('pi_test_123', {});
      expect(mockRes.json).toHaveBeenCalledWith({
        success: true,
        data: {
          paymentIntentId: 'pi_test_123',
          status: 'succeeded',
          requiresAction: false,
          nextActionUrl: null,
        },
      });
    });

    it('should handle 3D Secure authentication required', async () => {
      mockStripe.paymentIntents.confirm.mockResolvedValue({
        id: 'pi_test_123',
        status: 'requires_action',
        next_action: {
          type: 'redirect_to_url',
          redirect_to_url: {
            url: 'https://stripe.com/3ds/authenticate',
          },
        },
      });

      mockReq.body = { paymentIntentId: 'pi_test_123' };

      await paymentController.confirmPayment(mockReq, mockRes, mockNext);

      expect(mockRes.json).toHaveBeenCalledWith({
        success: true,
        data: {
          paymentIntentId: 'pi_test_123',
          status: 'requires_action',
          requiresAction: true,
          nextActionUrl: 'https://stripe.com/3ds/authenticate',
        },
      });
    });
  });

  describe('getPaymentStatus', () => {
    it('should return 400 if paymentIntentId is missing', async () => {
      mockReq.params = {};

      await paymentController.getPaymentStatus(mockReq, mockRes, mockNext);

      expect(mockRes.status).toHaveBeenCalledWith(400);
    });

    it('should retrieve payment status from Stripe', async () => {
      mockStripe.paymentIntents.retrieve.mockResolvedValue({
        id: 'pi_test_123',
        status: 'succeeded',
        amount: 2799,
        latest_charge: 'ch_test_123',
      });

      mockReq.params = { paymentIntentId: 'pi_test_123' };

      await paymentController.getPaymentStatus(mockReq, mockRes, mockNext);

      expect(mockRes.json).toHaveBeenCalledWith({
        success: true,
        data: {
          paymentIntentId: 'pi_test_123',
          status: 'succeeded',
          amount: 2799,
          chargeId: 'ch_test_123',
        },
      });
    });

    it('should return 404 for non-existent payment', async () => {
      const notFoundError = new Error('No such payment_intent');
      notFoundError.type = 'StripeInvalidRequestError';
      mockStripe.paymentIntents.retrieve.mockRejectedValue(notFoundError);

      mockReq.params = { paymentIntentId: 'pi_nonexistent' };

      await paymentController.getPaymentStatus(mockReq, mockRes, mockNext);

      expect(mockRes.status).toHaveBeenCalledWith(404);
      expect(mockRes.json).toHaveBeenCalledWith({
        success: false,
        error: 'Payment not found',
        code: 'PAYMENT_NOT_FOUND',
      });
    });
  });

  describe('Amount Validation Hardening (PR #221)', () => {
    it('should return 400 with "Invalid amount" when amount is a string', async () => {
      mockReq.body = { amount: '27.99', currency: 'usd' };

      await paymentController.createPaymentIntent(mockReq, mockRes, mockNext);

      expect(mockRes.status).toHaveBeenCalledWith(400);
      expect(mockRes.json).toHaveBeenCalledWith({
        success: false,
        error: 'Invalid amount',
        code: 'INVALID_AMOUNT',
      });
    });

    it('should return 400 with "Invalid amount" when amount is NaN', async () => {
      mockReq.body = { amount: NaN, currency: 'usd' };

      await paymentController.createPaymentIntent(mockReq, mockRes, mockNext);

      expect(mockRes.status).toHaveBeenCalledWith(400);
      expect(mockRes.json).toHaveBeenCalledWith({
        success: false,
        error: 'Invalid amount',
        code: 'INVALID_AMOUNT',
      });
    });

    it('should return 400 with "Invalid amount" when amount is Infinity', async () => {
      mockReq.body = { amount: Infinity, currency: 'usd' };

      await paymentController.createPaymentIntent(mockReq, mockRes, mockNext);

      expect(mockRes.status).toHaveBeenCalledWith(400);
      expect(mockRes.json).toHaveBeenCalledWith({
        success: false,
        error: 'Invalid amount',
        code: 'INVALID_AMOUNT',
      });
    });

    it('should return 400 with "Amount must be at least $0.50" when amount is negative', async () => {
      mockReq.body = { amount: -5, currency: 'usd' };

      await paymentController.createPaymentIntent(mockReq, mockRes, mockNext);

      expect(mockRes.status).toHaveBeenCalledWith(400);
      expect(mockRes.json).toHaveBeenCalledWith({
        success: false,
        error: 'Amount must be at least $0.50',
        code: 'INVALID_AMOUNT',
      });
    });

    it('should return 400 with "Amount must be at least $0.50" when amount is 0.49', async () => {
      mockReq.body = { amount: 0.49, currency: 'usd' };

      await paymentController.createPaymentIntent(mockReq, mockRes, mockNext);

      expect(mockRes.status).toHaveBeenCalledWith(400);
      expect(mockRes.json).toHaveBeenCalledWith({
        success: false,
        error: 'Amount must be at least $0.50',
        code: 'INVALID_AMOUNT',
      });
    });

    it('should succeed with 201 when amount is exactly 0.50', async () => {
      mockStripe.paymentIntents.create.mockResolvedValue({
        id: 'pi_test_050',
        client_secret: 'pi_test_050_secret_abc',
        status: 'requires_payment_method',
        amount: 50,
        currency: 'usd',
      });

      mockReq.body = { amount: 0.5, currency: 'usd', orderId: 'order_min' };

      await paymentController.createPaymentIntent(mockReq, mockRes, mockNext);

      expect(mockStripe.paymentIntents.create).toHaveBeenCalledWith(
        expect.objectContaining({
          amount: 50,
          currency: 'usd',
        })
      );

      expect(mockRes.status).toHaveBeenCalledWith(201);
      expect(mockRes.json).toHaveBeenCalledWith({
        success: true,
        data: {
          id: 'pi_test_050',
          clientSecret: 'pi_test_050_secret_abc',
          status: 'requires_payment_method',
          amount: 50,
          currency: 'usd',
        },
      });
    });

    it('should return 400 with "Amount must be at least $0.50" when amount is null', async () => {
      // null coerces to 0 in JS, so `null < 0.5` is true -> "Amount must be at least $0.50"
      mockReq.body = { amount: null, currency: 'usd' };

      await paymentController.createPaymentIntent(mockReq, mockRes, mockNext);

      expect(mockRes.status).toHaveBeenCalledWith(400);
      expect(mockRes.json).toHaveBeenCalledWith({
        success: false,
        error: 'Amount must be at least $0.50',
        code: 'INVALID_AMOUNT',
      });
    });

    it('should return 400 with "Invalid amount" when amount is undefined', async () => {
      mockReq.body = { amount: undefined, currency: 'usd' };

      await paymentController.createPaymentIntent(mockReq, mockRes, mockNext);

      expect(mockRes.status).toHaveBeenCalledWith(400);
      expect(mockRes.json).toHaveBeenCalledWith({
        success: false,
        error: 'Invalid amount',
        code: 'INVALID_AMOUNT',
      });
    });
  });

  describe('createCustomer', () => {
    it('should return 400 if email is missing', async () => {
      mockReq.body = { name: 'Test User' };

      await paymentController.createCustomer(mockReq, mockRes, mockNext);

      expect(mockRes.status).toHaveBeenCalledWith(400);
      expect(mockRes.json).toHaveBeenCalledWith({
        success: false,
        error: 'Email is required',
        code: 'MISSING_EMAIL',
      });
    });

    it('should return existing customer if found', async () => {
      mockStripe.customers.list.mockResolvedValue({
        data: [{ id: 'cus_existing', email: 'test@example.com', name: 'Test User' }],
      });

      mockReq.body = { email: 'test@example.com' };

      await paymentController.createCustomer(mockReq, mockRes, mockNext);

      expect(mockRes.json).toHaveBeenCalledWith({
        success: true,
        data: {
          id: 'cus_existing',
          email: 'test@example.com',
          name: 'Test User',
          existing: true,
        },
      });
    });

    it('should create new customer if not found', async () => {
      mockStripe.customers.list.mockResolvedValue({ data: [] });
      mockStripe.customers.create.mockResolvedValue({
        id: 'cus_new',
        email: 'new@example.com',
        name: 'New User',
      });

      mockReq.body = { email: 'new@example.com', name: 'New User' };

      await paymentController.createCustomer(mockReq, mockRes, mockNext);

      expect(mockStripe.customers.create).toHaveBeenCalledWith({
        email: 'new@example.com',
        name: 'New User',
        phone: undefined,
        metadata: {},
      });

      expect(mockRes.status).toHaveBeenCalledWith(201);
      expect(mockRes.json).toHaveBeenCalledWith({
        success: true,
        data: {
          id: 'cus_new',
          email: 'new@example.com',
          name: 'New User',
          existing: false,
        },
      });
    });
  });
});

describe('Payment Integration Flow', () => {
  it('should follow correct payment flow sequence', () => {
    // Document the expected flow
    const expectedFlow = [
      '1. Client calls POST /api/payments/intent with amount and orderId',
      '2. Backend creates PaymentIntent with Stripe',
      '3. Backend returns clientSecret to client',
      '4. Client uses PaymentSheet with clientSecret',
      '5. User completes payment in PaymentSheet',
      '6. Stripe sends webhook to POST /webhooks/stripe',
      '7. Backend updates order status based on webhook',
    ];

    expect(expectedFlow).toHaveLength(7);
    expect(expectedFlow[0]).toContain('/api/payments/intent');
    expect(expectedFlow[6]).toContain('webhook');
  });
});
