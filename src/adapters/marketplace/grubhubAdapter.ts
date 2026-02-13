/**
 * Grubhub Marketplace Adapter
 *
 * Handles webhook signature verification and order normalization
 * for Grubhub Marketplace orders.
 *
 * Grubhub uses HMAC-SHA256 for webhook signature verification.
 * Signature is sent in the `X-Grubhub-Signature` header.
 */

import crypto from 'crypto';
import type {
  MarketplaceOrderAdapter,
  NormalizedMarketplaceOrder,
  NormalizedMarketplaceItem,
} from '../../types/shared';

interface GrubhubOrderPayload {
  order_id: string;
  restaurant_id: string;
  fulfillment_type: 'delivery' | 'pickup';
  requested_at?: string;
  line_items: GrubhubItem[];
  diner: {
    name: string;
    phone?: string;
    email?: string;
  };
  delivery_info?: {
    address_line_1: string;
    address_line_2?: string;
    city: string;
    state: string;
    zip: string;
    latitude?: number;
    longitude?: number;
    instructions?: string;
  };
  special_instructions?: string;
  amounts: {
    subtotal: number; // cents
    tax: number; // cents
    delivery_fee: number; // cents
    tip: number; // cents
    total: number; // cents
  };
  status_callback_url?: string;
}

interface GrubhubItem {
  id: string;
  external_id: string;
  name: string;
  quantity: number;
  unit_price: number; // cents
  modifiers?: Array<{
    name: string;
    price: number;
    group_name?: string;
  }>;
  notes?: string;
}

export const grubhubAdapter: MarketplaceOrderAdapter = {
  provider: 'grubhub',

  verifySignature(rawBody: Buffer, signature: string, secret: string): boolean {
    const hmac = crypto.createHmac('sha256', secret);
    hmac.update(rawBody);
    const expectedSignature = hmac.digest('hex');
    return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expectedSignature));
  },

  normalizeOrder(payload: unknown, storeId: string): NormalizedMarketplaceOrder {
    const data = payload as GrubhubOrderPayload;

    const items: NormalizedMarketplaceItem[] = data.line_items.map((item) => ({
      externalItemId: item.id,
      menuItemId: item.external_id,
      name: item.name,
      quantity: item.quantity,
      unitPrice: item.unit_price,
      customizations: item.modifiers?.map((mod) => ({
        type: mod.group_name || 'modifier',
        name: mod.name,
        price: mod.price,
      })),
      specialInstructions: item.notes,
    }));

    return {
      storeId,
      orderType: data.fulfillment_type || 'delivery',
      items,
      customer: {
        name: data.diner.name,
        phone: data.diner.phone,
        email: data.diner.email,
      },
      deliveryAddress: data.delivery_info
        ? {
            street1: data.delivery_info.address_line_1,
            street2: data.delivery_info.address_line_2,
            city: data.delivery_info.city,
            state: data.delivery_info.state,
            zipCode: data.delivery_info.zip,
            latitude: data.delivery_info.latitude,
            longitude: data.delivery_info.longitude,
          }
        : undefined,
      deliveryInstructions: data.delivery_info?.instructions,
      subtotal: data.amounts.subtotal,
      taxAmount: data.amounts.tax,
      deliveryFee: data.amounts.delivery_fee,
      tipAmount: data.amounts.tip,
      totalAmount: data.amounts.total,
      specialInstructions: data.special_instructions,
      scheduledFor: data.requested_at,
      marketplaceMetadata: {
        provider: 'grubhub',
        externalOrderId: data.order_id,
        externalStoreId: data.restaurant_id,
        callbackUrl: data.status_callback_url,
        receivedAt: new Date().toISOString(),
      },
    };
  },
};
