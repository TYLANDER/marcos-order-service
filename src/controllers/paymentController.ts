/**
 * Payment Controller
 *
 * Handles Stripe PaymentIntent creation and management.
 * This is the server-side component of the payment flow:
 *
 * 1. Client requests PaymentIntent -> This controller creates it
 * 2. Client confirms payment with Stripe SDK using clientSecret
 * 3. Stripe sends webhook when payment succeeds -> stripeWebhookController handles it
 */

import { Request, Response, NextFunction } from 'express';
import Stripe from 'stripe';
import logger from '../utils/logger';
import { getRedis } from '../utils/redis';

let _stripe: Stripe | null = null;

function getStripe(): Stripe {
  if (!_stripe) {
    const key = process.env.STRIPE_SECRET_KEY;
    if (!key) {
      throw new Error('STRIPE_SECRET_KEY is not configured. Payment processing is unavailable.');
    }
    _stripe = new Stripe(key);
  }
  return _stripe;
}

interface CreatePaymentIntentBody {
  amount: number;
  currency?: string;
  orderId?: string;
  metadata?: Record<string, string>;
}

interface ConfirmPaymentBody {
  paymentIntentId: string;
  paymentMethodId?: string;
}

interface AttachPaymentMethodBody {
  customerId: string;
  paymentMethodId: string;
}

interface CreateCustomerBody {
  email: string;
  name?: string;
  phone?: string;
  metadata?: Record<string, string>;
}

const paymentController = {
  /**
   * Create a PaymentIntent
   * POST /api/payments/intent
   *
   * Request body:
   * - amount: number (in dollars, will be converted to cents)
   * - currency: string (default: 'usd')
   * - orderId: string (optional - for linking payment to order)
   * - metadata: object (optional - additional data to attach)
   */
  async createPaymentIntent(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const {
        amount,
        currency = 'usd',
        orderId,
        metadata = {},
      } = req.body as CreatePaymentIntentBody;

      // Validate amount
      if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0.5) {
        res.status(400).json({
          success: false,
          error: amount < 0.5 ? 'Amount must be at least $0.50' : 'Invalid amount',
          code: 'INVALID_AMOUNT',
        });
        return;
      }

      // Convert to cents (Stripe uses smallest currency unit)
      const amountInCents = Math.round(amount * 100);

      // Build metadata
      const paymentMetadata: Stripe.MetadataParam = {
        ...metadata,
        orderId: orderId || '',
        platform: (req.headers['x-platform'] as string) || 'unknown',
        createdAt: new Date().toISOString(),
      };

      logger.info('Creating PaymentIntent', {
        amount: amountInCents,
        currency,
        orderId,
      });

      // Create PaymentIntent with Stripe
      const paymentIntent = await getStripe().paymentIntents.create({
        amount: amountInCents,
        currency,
        metadata: paymentMetadata,
        automatic_payment_methods: {
          enabled: true,
        },
        // Enable Apple Pay, Google Pay, etc.
        payment_method_options: {
          card: {
            request_three_d_secure: 'automatic',
          },
        },
      });

      // Cache the payment intent for quick lookup
      const redis = getRedis();
      if (redis) {
        await redis.setEx(
          `payment:${paymentIntent.id}`,
          3600, // 1 hour TTL
          JSON.stringify({
            id: paymentIntent.id,
            amount: amountInCents,
            currency,
            orderId,
            status: paymentIntent.status,
            createdAt: new Date().toISOString(),
          })
        );
      }

      logger.info('PaymentIntent created', {
        paymentIntentId: paymentIntent.id,
        orderId,
        status: paymentIntent.status,
      });

      res.status(201).json({
        success: true,
        data: {
          id: paymentIntent.id,
          clientSecret: paymentIntent.client_secret,
          status: paymentIntent.status,
          amount: amountInCents,
          currency,
        },
      });
    } catch (error) {
      const err = error as Stripe.errors.StripeError;
      logger.error('Failed to create PaymentIntent', {
        error: err.message,
        type: err.type,
      });

      // Handle Stripe-specific errors
      if (err.type === 'StripeCardError') {
        res.status(400).json({
          success: false,
          error: err.message,
          code: err.code,
        });
        return;
      }

      next(error);
    }
  },

  /**
   * Confirm a PaymentIntent (server-side confirmation)
   * POST /api/payments/confirm
   *
   * Note: Most confirmations happen client-side with Stripe SDK.
   * This endpoint is for server-side confirmation scenarios.
   */
  async confirmPayment(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { paymentIntentId, paymentMethodId } = req.body as ConfirmPaymentBody;

      if (!paymentIntentId) {
        res.status(400).json({
          success: false,
          error: 'Payment intent ID is required',
          code: 'MISSING_PAYMENT_INTENT',
        });
        return;
      }

      logger.info('Confirming PaymentIntent', { paymentIntentId });

      const confirmParams: Stripe.PaymentIntentConfirmParams = {};
      if (paymentMethodId) {
        confirmParams.payment_method = paymentMethodId;
      }

      const paymentIntent = await getStripe().paymentIntents.confirm(paymentIntentId, confirmParams);

      // Update cache
      const redis = getRedis();
      if (redis) {
        const cached = await redis.get(`payment:${paymentIntentId}`);
        if (cached) {
          const data = JSON.parse(cached);
          data.status = paymentIntent.status;
          data.confirmedAt = new Date().toISOString();
          await redis.setEx(`payment:${paymentIntentId}`, 3600, JSON.stringify(data));
        }
      }

      logger.info('PaymentIntent confirmed', {
        paymentIntentId,
        status: paymentIntent.status,
      });

      res.json({
        success: true,
        data: {
          paymentIntentId: paymentIntent.id,
          status: paymentIntent.status,
          requiresAction: paymentIntent.status === 'requires_action',
          nextActionUrl: paymentIntent.next_action?.redirect_to_url?.url || null,
        },
      });
    } catch (error) {
      const err = error as Stripe.errors.StripeError;
      logger.error('Failed to confirm PaymentIntent', {
        error: err.message,
        paymentIntentId: (req.body as ConfirmPaymentBody).paymentIntentId,
      });

      if (err.type === 'StripeCardError') {
        res.status(400).json({
          success: false,
          error: err.message,
          code: err.code,
        });
        return;
      }

      next(error);
    }
  },

  /**
   * Get PaymentIntent status
   * GET /api/payments/status/:paymentIntentId
   */
  async getPaymentStatus(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const paymentIntentId = req.params.paymentIntentId as string;

      if (!paymentIntentId) {
        res.status(400).json({
          success: false,
          error: 'Payment intent ID is required',
          code: 'MISSING_PAYMENT_INTENT',
        });
        return;
      }

      // Try cache first
      const redis = getRedis();
      if (redis) {
        const cached = await redis.get(`payment:${paymentIntentId}`);
        if (cached) {
          const data = JSON.parse(cached);
          // If succeeded or failed, return cached
          if (['succeeded', 'canceled'].includes(data.status)) {
            res.json({
              success: true,
              data: {
                paymentIntentId: data.id,
                status: data.status,
                amount: data.amount,
              },
              cached: true,
            });
            return;
          }
        }
      }

      // Get fresh status from Stripe
      const paymentIntent = await getStripe().paymentIntents.retrieve(paymentIntentId);

      // Update cache
      if (redis) {
        await redis.setEx(
          `payment:${paymentIntentId}`,
          3600,
          JSON.stringify({
            id: paymentIntent.id,
            status: paymentIntent.status,
            amount: paymentIntent.amount,
            currency: paymentIntent.currency,
          })
        );
      }

      res.json({
        success: true,
        data: {
          paymentIntentId: paymentIntent.id,
          status: paymentIntent.status,
          amount: paymentIntent.amount,
          chargeId: paymentIntent.latest_charge || null,
        },
      });
    } catch (error) {
      const err = error as Stripe.errors.StripeError;
      logger.error('Failed to get payment status', {
        error: err.message,
        paymentIntentId: req.params.paymentIntentId,
      });

      if (err.type === 'StripeInvalidRequestError') {
        res.status(404).json({
          success: false,
          error: 'Payment not found',
          code: 'PAYMENT_NOT_FOUND',
        });
        return;
      }

      next(error);
    }
  },

  /**
   * Attach a payment method to a customer
   * POST /api/payments/methods/attach
   */
  async attachPaymentMethod(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { customerId, paymentMethodId } = req.body as AttachPaymentMethodBody;

      if (!customerId || !paymentMethodId) {
        res.status(400).json({
          success: false,
          error: 'Customer ID and payment method ID are required',
          code: 'MISSING_PARAMS',
        });
        return;
      }

      logger.info('Attaching payment method', { customerId, paymentMethodId });

      const paymentMethod = await getStripe().paymentMethods.attach(paymentMethodId, {
        customer: customerId,
      });

      res.json({
        success: true,
        data: {
          id: paymentMethod.id,
          type: paymentMethod.type,
          card: paymentMethod.card
            ? {
                brand: paymentMethod.card.brand,
                last4: paymentMethod.card.last4,
                expMonth: paymentMethod.card.exp_month,
                expYear: paymentMethod.card.exp_year,
              }
            : null,
          isDefault: false,
        },
      });
    } catch (error) {
      const err = error as Error;
      logger.error('Failed to attach payment method', {
        error: err.message,
        customerId: (req.body as AttachPaymentMethodBody).customerId,
      });
      next(error);
    }
  },

  /**
   * List customer's payment methods
   * GET /api/payments/methods?customerId=xxx
   */
  async listPaymentMethods(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { customerId } = req.query as { customerId?: string };

      if (!customerId) {
        res.status(400).json({
          success: false,
          error: 'Customer ID is required',
          code: 'MISSING_CUSTOMER_ID',
        });
        return;
      }

      const paymentMethods = await getStripe().paymentMethods.list({
        customer: customerId,
        type: 'card',
      });

      const methods = paymentMethods.data.map((pm) => ({
        id: pm.id,
        type: pm.type,
        card: pm.card
          ? {
              brand: pm.card.brand,
              last4: pm.card.last4,
              expMonth: pm.card.exp_month,
              expYear: pm.card.exp_year,
            }
          : null,
        isDefault: false, // Would need to check customer's default payment method
      }));

      res.json({
        success: true,
        data: methods,
      });
    } catch (error) {
      const err = error as Error;
      logger.error('Failed to list payment methods', {
        error: err.message,
        customerId: req.query.customerId,
      });
      next(error);
    }
  },

  /**
   * Create or retrieve a Stripe Customer
   * POST /api/payments/customers
   */
  async createCustomer(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { email, name, phone, metadata = {} } = req.body as CreateCustomerBody;

      if (!email) {
        res.status(400).json({
          success: false,
          error: 'Email is required',
          code: 'MISSING_EMAIL',
        });
        return;
      }

      // Check if customer exists
      const existingCustomers = await getStripe().customers.list({
        email,
        limit: 1,
      });

      if (existingCustomers.data.length > 0) {
        res.json({
          success: true,
          data: {
            id: existingCustomers.data[0].id,
            email: existingCustomers.data[0].email,
            name: existingCustomers.data[0].name,
            existing: true,
          },
        });
        return;
      }

      // Create new customer
      const customer = await getStripe().customers.create({
        email,
        name,
        phone,
        metadata,
      });

      logger.info('Stripe customer created', { customerId: customer.id, email });

      res.status(201).json({
        success: true,
        data: {
          id: customer.id,
          email: customer.email,
          name: customer.name,
          existing: false,
        },
      });
    } catch (error) {
      const err = error as Error;
      logger.error('Failed to create customer', { error: err.message });
      next(error);
    }
  },
};

export default paymentController;
