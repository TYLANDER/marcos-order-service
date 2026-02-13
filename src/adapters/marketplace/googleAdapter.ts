/**
 * Google Food Ordering Marketplace Adapter
 *
 * Handles webhook signature verification and order normalization
 * for Google Food Ordering orders.
 *
 * Google uses HMAC-SHA256 for webhook signature verification.
 * Signature is sent in the `X-Google-Signature` header.
 */

import crypto from 'crypto';
import type {
  MarketplaceOrderAdapter,
  NormalizedMarketplaceOrder,
  NormalizedMarketplaceItem,
} from '../../types/shared';

interface GoogleOrderPayload {
  order_id: string;
  merchant_id: string;
  fulfillment_type: 'DELIVERY' | 'PICKUP';
  requested_delivery_time?: string;
  line_items: GoogleItem[];
  buyer_info: {
    display_name: string;
    phone_number?: string;
    email?: string;
  };
  delivery_address?: {
    street_address: string;
    extended_address?: string;
    locality: string;
    region: string;
    postal_code: string;
    latitude?: number;
    longitude?: number;
  };
  delivery_notes?: string;
  special_instructions?: string;
  price_summary: {
    subtotal_amount: number; // cents
    tax_amount: number; // cents
    delivery_fee: number; // cents
    gratuity: number; // cents
    total_amount: number; // cents
  };
  update_url?: string;
}

interface GoogleItem {
  item_id: string;
  merchant_item_id: string;
  name: string;
  quantity: number;
  unit_price: number; // cents
  add_ons?: Array<{
    name: string;
    price: number;
    type?: string;
  }>;
  notes?: string;
}

export const googleAdapter: MarketplaceOrderAdapter = {
  provider: 'google',

  verifySignature(rawBody: Buffer, signature: string, secret: string): boolean {
    const hmac = crypto.createHmac('sha256', secret);
    hmac.update(rawBody);
    const expectedSignature = hmac.digest('hex');
    return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expectedSignature));
  },

  normalizeOrder(payload: unknown, storeId: string): NormalizedMarketplaceOrder {
    const data = payload as GoogleOrderPayload;

    const items: NormalizedMarketplaceItem[] = data.line_items.map((item) => ({
      externalItemId: item.item_id,
      menuItemId: item.merchant_item_id,
      name: item.name,
      quantity: item.quantity,
      unitPrice: item.unit_price,
      customizations: item.add_ons?.map((addon) => ({
        type: addon.type || 'addon',
        name: addon.name,
        price: addon.price,
      })),
      specialInstructions: item.notes,
    }));

    return {
      storeId,
      orderType: data.fulfillment_type === 'PICKUP' ? 'pickup' : 'delivery',
      items,
      customer: {
        name: data.buyer_info.display_name,
        phone: data.buyer_info.phone_number,
        email: data.buyer_info.email,
      },
      deliveryAddress: data.delivery_address
        ? {
            street1: data.delivery_address.street_address,
            street2: data.delivery_address.extended_address,
            city: data.delivery_address.locality,
            state: data.delivery_address.region,
            zipCode: data.delivery_address.postal_code,
            latitude: data.delivery_address.latitude,
            longitude: data.delivery_address.longitude,
          }
        : undefined,
      deliveryInstructions: data.delivery_notes,
      subtotal: data.price_summary.subtotal_amount,
      taxAmount: data.price_summary.tax_amount,
      deliveryFee: data.price_summary.delivery_fee,
      tipAmount: data.price_summary.gratuity,
      totalAmount: data.price_summary.total_amount,
      specialInstructions: data.special_instructions,
      scheduledFor: data.requested_delivery_time,
      marketplaceMetadata: {
        provider: 'google',
        externalOrderId: data.order_id,
        externalStoreId: data.merchant_id,
        callbackUrl: data.update_url,
        receivedAt: new Date().toISOString(),
      },
    };
  },
};
