/**
 * Type definitions for Order Service
 */

import { Request, Response, NextFunction } from "express";
import type { ApiResponse, Timestamps, PaginatedResponse } from "./shared";

// Re-export shared types for local usage
export type { ApiResponse, Timestamps, PaginatedResponse };

// ============================================
// Order Types
// ============================================

export type OrderType = "Delivery" | "Pickup" | "DineIn";
export type OrderStatus =
  | "pending"
  | "confirmed"
  | "preparing"
  | "ready"
  | "out_for_delivery"
  | "delivered"
  | "completed"
  | "cancelled";

export type PaymentStatus =
  | "pending"
  | "authorized"
  | "captured"
  | "failed"
  | "refunded";

export interface OrderItem {
  id: string;
  menuItemId: string;
  name: string;
  quantity: number;
  unitPrice: number;
  customizations?: string[];
  specialInstructions?: string;
}

export interface DeliveryInfo {
  street1: string;
  street2?: string;
  city: string;
  state: string;
  zipCode: string;
  deliveryInstructions?: string;
  latitude?: number;
  longitude?: number;
}

export interface GuestInfo {
  firstName: string;
  lastName: string;
  email: string;
  phoneNumber: string;
}

export interface PaymentInfo {
  method: "credit-card" | "apple-pay" | "google-pay" | "cash";
  amount: number;
  tip?: number;
  paymentIntentId?: string;
}

export interface Order {
  id: string;
  storeId: string;
  customerId?: string;
  guestInfo?: GuestInfo;
  orderType: OrderType;
  status: OrderStatus;
  items: OrderItem[];
  subtotal: number;
  tax: number;
  deliveryFee: number;
  tip: number;
  total: number;
  deliveryInfo?: DeliveryInfo;
  payment?: PaymentInfo;
  paymentStatus: PaymentStatus;
  paymentIntentId?: string;
  estimatedReadyTime?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateOrderRequest {
  storeId: string;
  customerId?: string;
  guestInfo?: GuestInfo;
  orderType: OrderType;
  items: Omit<OrderItem, "id">[];
  deliveryInfo?: DeliveryInfo;
  payment: PaymentInfo;
  tipAmount?: number;
  email?: string;
}

export interface UpdateOrderStatusRequest {
  status: OrderStatus;
  reason?: string;
}

// ============================================
// Payment Types
// ============================================

export interface CreatePaymentIntentRequest {
  amount: number;
  currency?: string;
  orderId?: string;
  customerId?: string;
  metadata?: Record<string, string>;
}

export interface PaymentIntent {
  id: string;
  clientSecret: string;
  amount: number;
  currency: string;
  status: string;
}

export interface StripeWebhookEvent {
  id: string;
  type: string;
  data: {
    object: Record<string, unknown>;
  };
}

// ============================================
// Express Extensions
// ============================================

export interface AuthenticatedRequest extends Request {
  user?: {
    id: string;
    email: string;
    role: string;
  };
}

export type AsyncRequestHandler = (
  req: Request,
  res: Response,
  next: NextFunction,
) => Promise<void>;

// ============================================
// WebSocket Types
// ============================================

export interface WSMessage {
  type: string;
  orderId?: string;
  payload?: unknown;
}

export interface OrderStatusUpdate {
  orderId: string;
  status: OrderStatus;
  timestamp: Date;
  estimatedReadyTime?: Date;
  message?: string;
}

// ============================================
// Event Types
// ============================================

export type OrderEvent =
  | { type: "ORDER_CREATED"; order: Order }
  | {
      type: "ORDER_STATUS_UPDATED";
      orderId: string;
      status: OrderStatus;
      previousStatus: OrderStatus;
    }
  | {
      type: "ORDER_PAYMENT_COMPLETED";
      orderId: string;
      paymentIntentId: string;
    }
  | { type: "ORDER_CANCELLED"; orderId: string; reason?: string };

// ============================================
// Config Types
// ============================================

export interface ServiceConfig {
  port: number;
  databaseUrl: string;
  redisUrl?: string;
  rabbitMqUrl?: string;
  stripeSecretKey?: string;
  jwtSecret: string;
  environment: "development" | "staging" | "production";
}
