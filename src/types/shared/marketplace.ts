/**
 * Third-party marketplace order aggregation types.
 * Supports DoorDash, Uber Eats, Grubhub, and Google Food Ordering.
 * Inlined from the monorepo shared types package.
 */

export type MarketplaceProvider =
  | "doordash"
  | "ubereats"
  | "grubhub"
  | "google";

export interface MarketplaceMetadata {
  provider: MarketplaceProvider;
  externalOrderId: string;
  externalStoreId?: string;
  callbackUrl?: string;
  receivedAt: string;
}

export type MarketplaceWebhookEventType =
  | "order.created"
  | "order.cancelled"
  | "order.updated";

export interface MarketplaceWebhookEvent {
  provider: MarketplaceProvider;
  eventType: MarketplaceWebhookEventType;
  externalOrderId: string;
  payload: unknown;
}

export interface MarketplaceOrderAdapter {
  provider: MarketplaceProvider;
  verifySignature(
    rawBody: Uint8Array,
    signature: string,
    secret: string,
  ): boolean;
  normalizeOrder(payload: unknown, storeId: string): NormalizedMarketplaceOrder;
}

export interface NormalizedMarketplaceOrder {
  storeId: string;
  orderType: "delivery" | "pickup";
  items: NormalizedMarketplaceItem[];
  customer: {
    name: string;
    phone?: string;
    email?: string;
  };
  deliveryAddress?: {
    street1: string;
    street2?: string;
    city: string;
    state: string;
    zipCode: string;
    latitude?: number;
    longitude?: number;
  };
  deliveryInstructions?: string;
  subtotal: number;
  taxAmount: number;
  deliveryFee: number;
  tipAmount: number;
  totalAmount: number;
  specialInstructions?: string;
  scheduledFor?: string;
  marketplaceMetadata: MarketplaceMetadata;
}

export interface NormalizedMarketplaceItem {
  externalItemId: string;
  menuItemId: string;
  name: string;
  quantity: number;
  unitPrice: number;
  customizations?: Array<{
    type: string;
    name: string;
    price?: number;
  }>;
  specialInstructions?: string;
}

export type MarketplaceStatusMap = Record<string, string>;

export const MARKETPLACE_STATUS_MAPS: Record<
  MarketplaceProvider,
  MarketplaceStatusMap
> = {
  doordash: {
    confirmed: "CONFIRMED",
    preparing: "IN_PROGRESS",
    ready: "READY_FOR_PICKUP",
    out_for_delivery: "PICKED_UP",
    completed: "DELIVERED",
    cancelled: "CANCELLED",
  },
  ubereats: {
    confirmed: "ACCEPTED",
    preparing: "PREPARING",
    ready: "READY",
    out_for_delivery: "PICKED_UP",
    completed: "DELIVERED",
    cancelled: "CANCELLED",
  },
  grubhub: {
    confirmed: "CONFIRMED",
    preparing: "IN_PROGRESS",
    ready: "READY",
    out_for_delivery: "EN_ROUTE",
    completed: "DELIVERED",
    cancelled: "CANCELLED",
  },
  google: {
    confirmed: "CONFIRMED",
    preparing: "PREPARING",
    ready: "READY_FOR_PICKUP",
    out_for_delivery: "PICKED_UP",
    completed: "DELIVERED",
    cancelled: "CANCELLED",
  },
};
