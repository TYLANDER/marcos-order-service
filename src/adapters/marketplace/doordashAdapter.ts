/**
 * DoorDash Marketplace Adapter
 *
 * Handles webhook signature verification and order normalization
 * for DoorDash Marketplace orders.
 *
 * DoorDash uses HMAC-SHA256 for webhook signature verification.
 * Signature is sent in the `X-DoorDash-Signature` header.
 */

import crypto from 'crypto';
import type {
  MarketplaceOrderAdapter,
  NormalizedMarketplaceOrder,
  NormalizedMarketplaceItem,
} from '../../types/shared';

interface DoorDashOrderPayload {
  order_id: string;
  store_id: string;
  order_type: 'delivery' | 'pickup';
  scheduled_pickup_time?: string;
  items: DoorDashItem[];
  customer: {
    first_name: string;
    last_name: string;
    phone_number?: string;
    email?: string;
  };
  delivery_address?: {
    street: string;
    unit?: string;
    city: string;
    state: string;
    zip_code: string;
    lat?: number;
    lng?: number;
  };
  delivery_instructions?: string;
  special_instructions?: string;
  subtotal: number; // cents
  tax: number; // cents
  delivery_fee: number; // cents
  tip: number; // cents
  total: number; // cents
  callback_url?: string;
}

interface DoorDashItem {
  id: string;
  merchant_item_id: string;
  name: string;
  quantity: number;
  price: number; // cents per unit
  options?: Array<{
    name: string;
    price: number;
    category?: string;
  }>;
  special_instructions?: string;
}

export const doordashAdapter: MarketplaceOrderAdapter = {
  provider: 'doordash',

  verifySignature(rawBody: Buffer, signature: string, secret: string): boolean {
    const hmac = crypto.createHmac('sha256', secret);
    hmac.update(rawBody);
    const expectedSignature = hmac.digest('hex');
    return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expectedSignature));
  },

  normalizeOrder(payload: unknown, storeId: string): NormalizedMarketplaceOrder {
    const data = payload as DoorDashOrderPayload;

    const items: NormalizedMarketplaceItem[] = data.items.map((item) => ({
      externalItemId: item.id,
      menuItemId: item.merchant_item_id,
      name: item.name,
      quantity: item.quantity,
      unitPrice: item.price,
      customizations: item.options?.map((opt) => ({
        type: opt.category || 'extra',
        name: opt.name,
        price: opt.price,
      })),
      specialInstructions: item.special_instructions,
    }));

    return {
      storeId,
      orderType: data.order_type || 'delivery',
      items,
      customer: {
        name: `${data.customer.first_name} ${data.customer.last_name}`.trim(),
        phone: data.customer.phone_number,
        email: data.customer.email,
      },
      deliveryAddress: data.delivery_address
        ? {
            street1: data.delivery_address.street,
            street2: data.delivery_address.unit,
            city: data.delivery_address.city,
            state: data.delivery_address.state,
            zipCode: data.delivery_address.zip_code,
            latitude: data.delivery_address.lat,
            longitude: data.delivery_address.lng,
          }
        : undefined,
      deliveryInstructions: data.delivery_instructions,
      subtotal: data.subtotal,
      taxAmount: data.tax,
      deliveryFee: data.delivery_fee,
      tipAmount: data.tip,
      totalAmount: data.total,
      specialInstructions: data.special_instructions,
      scheduledFor: data.scheduled_pickup_time,
      marketplaceMetadata: {
        provider: 'doordash',
        externalOrderId: data.order_id,
        externalStoreId: data.store_id,
        callbackUrl: data.callback_url,
        receivedAt: new Date().toISOString(),
      },
    };
  },
};
