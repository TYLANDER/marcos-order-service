/**
 * Uber Eats Marketplace Adapter
 *
 * Handles webhook signature verification and order normalization
 * for Uber Eats Marketplace orders.
 *
 * Uber Eats uses HMAC-SHA256 for webhook signature verification.
 * Signature is sent in the `X-Uber-Signature` header.
 */

import crypto from 'crypto';
import type {
  MarketplaceOrderAdapter,
  NormalizedMarketplaceOrder,
  NormalizedMarketplaceItem,
} from '../../types/shared';

interface UberEatsOrderPayload {
  id: string;
  store: {
    id: string;
    name: string;
  };
  type: 'DELIVERY' | 'PICK_UP';
  scheduled_time?: string;
  cart: {
    items: UberEatsItem[];
    special_instructions?: string;
  };
  eater: {
    first_name: string;
    last_name: string;
    phone: string;
  };
  dropoff?: {
    address: {
      address1: string;
      address2?: string;
      city: string;
      region: string;
      postal_code: string;
    };
    latitude?: number;
    longitude?: number;
    notes?: string;
  };
  pricing: {
    subtotal: number; // cents
    tax: number; // cents
    delivery_fee: number; // cents
    tip: number; // cents
    total: number; // cents
  };
  webhook_url?: string;
}

interface UberEatsItem {
  id: string;
  external_id: string;
  title: string;
  quantity: number;
  price: number; // cents per unit
  selected_modifier_groups?: Array<{
    title: string;
    selected_items: Array<{
      title: string;
      price: number;
    }>;
  }>;
  special_instructions?: string;
}

export const ubereatsAdapter: MarketplaceOrderAdapter = {
  provider: 'ubereats',

  verifySignature(rawBody: Buffer, signature: string, secret: string): boolean {
    const hmac = crypto.createHmac('sha256', secret);
    hmac.update(rawBody);
    const expectedSignature = hmac.digest('hex');
    return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expectedSignature));
  },

  normalizeOrder(payload: unknown, storeId: string): NormalizedMarketplaceOrder {
    const data = payload as UberEatsOrderPayload;

    const items: NormalizedMarketplaceItem[] = data.cart.items.map((item) => {
      const customizations = item.selected_modifier_groups?.flatMap((group) =>
        group.selected_items.map((mod) => ({
          type: group.title,
          name: mod.title,
          price: mod.price,
        }))
      );

      return {
        externalItemId: item.id,
        menuItemId: item.external_id,
        name: item.title,
        quantity: item.quantity,
        unitPrice: item.price,
        customizations: customizations?.length ? customizations : undefined,
        specialInstructions: item.special_instructions,
      };
    });

    return {
      storeId,
      orderType: data.type === 'PICK_UP' ? 'pickup' : 'delivery',
      items,
      customer: {
        name: `${data.eater.first_name} ${data.eater.last_name}`.trim(),
        phone: data.eater.phone,
      },
      deliveryAddress: data.dropoff
        ? {
            street1: data.dropoff.address.address1,
            street2: data.dropoff.address.address2,
            city: data.dropoff.address.city,
            state: data.dropoff.address.region,
            zipCode: data.dropoff.address.postal_code,
            latitude: data.dropoff.latitude,
            longitude: data.dropoff.longitude,
          }
        : undefined,
      deliveryInstructions: data.dropoff?.notes,
      subtotal: data.pricing.subtotal,
      taxAmount: data.pricing.tax,
      deliveryFee: data.pricing.delivery_fee,
      tipAmount: data.pricing.tip,
      totalAmount: data.pricing.total,
      specialInstructions: data.cart.special_instructions,
      scheduledFor: data.scheduled_time,
      marketplaceMetadata: {
        provider: 'ubereats',
        externalOrderId: data.id,
        externalStoreId: data.store.id,
        callbackUrl: data.webhook_url,
        receivedAt: new Date().toISOString(),
      },
    };
  },
};
