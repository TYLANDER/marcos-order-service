/**
 * Store capacity management types.
 * Inlined from the monorepo shared types package.
 */

import { OrderType } from "./orders";

export interface CapacitySettings {
  storeId: string;
  highDemandThreshold: number;
  demandMessage: string;
  orderTypePriority: OrderType[];
  updatedAt: string;
  updatedBy: string;
}

export interface StorePauseState {
  paused: boolean;
  pauseReason?: string;
  pausedBy?: string;
  pausedAt?: string;
  pausedOrderTypes?: OrderType[];
}

export interface OrderCapacityInfo {
  currentLoad: number;
  estimatedWaitTime: number;
  highDemand: boolean;
  demandMessage?: string;
  queueDepth: "LIGHT" | "MODERATE" | "BUSY" | "VERY_BUSY";
}

export interface StoreCapacityResponse {
  storeId: string;
  currentLoad: number;
  acceptingOrders: boolean;
  estimatedWaitTime: number;
  orderBreakdown: {
    delivery: number;
    pickup: number;
    dine_in: number;
  };
  staffing: {
    insideStaff: number;
    drivers: number;
  };
  peakStatus: {
    isPeakHour: boolean;
    peakMultiplier: number;
  };
  pauseState: StorePauseState;
}

export interface CapacityEvent {
  storeId: string;
  eventType:
    | "order.high_demand"
    | "order.store_paused"
    | "order.store_unpaused";
  currentLoad: number;
  estimatedWaitTime: number;
  highDemand: boolean;
  orderType?: OrderType;
  timestamp: string;
}
