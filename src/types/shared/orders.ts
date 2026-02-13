/**
 * Order-related type definitions.
 * Inlined from the monorepo shared types package.
 */

import { Address, Timestamps } from "./common";

export type OrderType = "delivery" | "pickup" | "dine_in";

export type OrderStatus =
  | "pending"
  | "pending_payment"
  | "pending_authentication"
  | "payment_failed"
  | "confirmed"
  | "preparing"
  | "ready"
  | "out_for_delivery"
  | "completed"
  | "cancelled";

export type PaymentStatus =
  | "pending"
  | "requires_action"
  | "authorized"
  | "succeeded"
  | "captured"
  | "failed"
  | "refunded"
  | "partial_refund"
  | "cancelled";

export type OrderSource =
  | "app"
  | "web"
  | "phone"
  | "pos"
  | "third_party"
  | "voice";

export interface OrderItemCustomization {
  type: "topping" | "size" | "crust" | "sauce" | "cheese" | "extra" | "removal";
  name: string;
  price?: number;
  quantity?: number;
}

export interface OrderItem {
  id: string;
  menuItemId: string;
  variationId?: string;
  name: string;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
  customizations?: OrderItemCustomization[];
  specialInstructions?: string;
}

export interface Order extends Timestamps {
  id: string;
  orderNumber: string;
  storeId: string;
  customerId?: string;
  orderType: OrderType;
  status: OrderStatus;
  scheduledFor?: string;
  confirmedAt?: string;
  preparingAt?: string;
  readyAt?: string;
  completedAt?: string;
  cancelledAt?: string;
  items: OrderItem[];
  subtotal: number;
  taxAmount: number;
  deliveryFee: number;
  serviceFee: number;
  tipAmount: number;
  discountAmount: number;
  totalAmount: number;
  paymentStatus: PaymentStatus;
  paymentMethod?: string;
  paymentIntentId?: string;
  paidAmount?: number;
  paidAt?: string;
  deliveryAddress?: Address;
  contactName?: string;
  contactPhone?: string;
  deliveryInstructions?: string;
  estimatedDeliveryTime?: string;
  actualDeliveryTime?: string;
  specialInstructions?: string;
  source: OrderSource;
  promoCode?: string;
}

export interface CreateOrderRequest {
  storeId: string;
  customerId?: string;
  orderType: OrderType;
  items: CreateOrderItemRequest[];
  scheduledFor?: string;
  deliveryAddress?: Address;
  contactName?: string;
  contactPhone?: string;
  deliveryInstructions?: string;
  paymentMethod?: string;
  tipAmount?: number;
  promoCode?: string;
  specialInstructions?: string;
}

export interface CreateOrderItemRequest {
  menuItemId: string;
  variationId?: string;
  quantity: number;
  customizations?: OrderItemCustomization[];
  specialInstructions?: string;
}

export interface UpdateOrderStatusRequest {
  status: OrderStatus;
  reason?: string;
}

export interface OrderSummary {
  id: string;
  orderNumber: string;
  status: OrderStatus;
  orderType: OrderType;
  totalAmount: number;
  itemCount: number;
  createdAt: string;
  customerName?: string;
}

export interface OrderTracking {
  orderId: string;
  orderNumber: string;
  status: OrderStatus;
  estimatedDeliveryTime?: string;
  driverLocation?: {
    latitude: number;
    longitude: number;
    heading?: number;
    updatedAt: string;
  };
  statusHistory: {
    status: OrderStatus;
    timestamp: string;
  }[];
}
