import Joi, { Schema } from 'joi';
import { Request, Response, NextFunction, RequestHandler } from 'express';

interface ValidationError {
  field: string;
  message: string;
}

export const orderSchema: Schema = Joi.object({
  storeId: Joi.string().uuid().required(),
  customerId: Joi.string().uuid().optional().allow(null),
  orderType: Joi.string().valid('delivery', 'pickup', 'dine_in', 'Delivery', 'Pickup').required(),

  items: Joi.array()
    .items(
      Joi.object({
        menuItemId: Joi.string().uuid().required(),
        variationId: Joi.string().uuid().optional(),
        name: Joi.string().optional(), // Allow name from iOS app
        quantity: Joi.number().integer().min(1).required(),
        unitPrice: Joi.number().positive().required(),
        totalPrice: Joi.number().optional(),
        customizations: Joi.alternatives().try(Joi.object(), Joi.array()).optional(),
        specialInstructions: Joi.string().max(500).optional().allow(null),
      })
    )
    .min(1)
    .required(),

  paymentMethod: Joi.string().optional(),

  // Flexible delivery info - accepts both formats
  deliveryInfo: Joi.when('orderType', {
    is: Joi.string().valid('delivery', 'Delivery'),
    then: Joi.object({
      addressId: Joi.string().uuid().optional(),
      streetAddress: Joi.string().optional(),
      streetAddress2: Joi.string().optional().allow('', null),
      street1: Joi.string().optional(),
      street2: Joi.string().optional().allow('', null),
      city: Joi.string().optional(),
      state: Joi.string().optional(),
      zipCode: Joi.string().optional(),
      latitude: Joi.number().optional(),
      longitude: Joi.number().optional(),
      contactName: Joi.string().optional(),
      contactPhone: Joi.string().optional(),
      instructions: Joi.string().max(500).optional().allow('', null),
      deliveryInstructions: Joi.string().max(500).optional().allow('', null),
      contactlessDelivery: Joi.boolean().optional(),
      address: Joi.object().optional(), // Allow nested address object from iOS
    }).optional(),
    otherwise: Joi.optional(),
  }),

  // Also accept payment object from iOS (with Stripe PaymentIntent support)
  payment: Joi.object({
    method: Joi.string().optional(),
    tokenId: Joi.string().optional(), // Stripe PaymentIntent ID (pi_xxx)
    last4Digits: Joi.string().optional(),
    cardType: Joi.string().optional(),
    amount: Joi.number().optional(),
    tip: Joi.number().optional(),
  }).optional(),

  pricing: Joi.object().optional(),

  tipAmount: Joi.number().min(0).optional(),
  deliveryFee: Joi.number().min(0).optional(),
  specialInstructions: Joi.string().max(1000).optional().allow('', null),
  promoCode: Joi.string().optional().allow('', null),
  source: Joi.string().optional(),

  // Guest info from iOS
  guestInfo: Joi.object({
    firstName: Joi.string().optional(),
    lastName: Joi.string().optional(),
    email: Joi.string().email().optional(),
    phoneNumber: Joi.string().optional(),
  }).optional(),

  email: Joi.string().email().optional(),
});

export const validateOrder: RequestHandler = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  const { error } = orderSchema.validate(req.body, {
    abortEarly: false,
    allowUnknown: true, // Be flexible with unknown fields
  });

  if (error) {
    const errors: ValidationError[] = error.details.map((detail) => ({
      field: detail.path.join('.'),
      message: detail.message,
    }));

    res.status(400).json({
      success: false,
      message: 'Validation failed',
      errors,
    });
    return;
  }

  next();
};
