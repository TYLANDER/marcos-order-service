/**
 * POS (Point-of-Sale) integration type definitions.
 * Inlined from the monorepo shared types package.
 */

import { Order, OrderStatus } from "./orders";

export type PosProvider =
  | "square"
  | "toast"
  | "ncr_aloha"
  | "hungerrush"
  | "speedline";

export interface PosAdapter {
  readonly provider: PosProvider;
  pushOrder(order: Order, config: StorePosConfig): Promise<PosOrderResult>;
  testConnection(config: StorePosConfig): Promise<PosConnectionStatus>;
  getMenu(config: StorePosConfig): Promise<PosMenuItem[]>;
  handleCallback(payload: unknown): Promise<PosStatusUpdate | null>;
}

export interface StorePosConfig {
  storeId: string;
  provider: PosProvider;
  enabled: boolean;
  credentials: Record<string, string>;
  menuMappings: PosMenuMapping[];
  settings: {
    autoAcceptOrders: boolean;
    syncMenuOnPush: boolean;
    retryPolicy: { maxAttempts: number; backoffMs: number[] };
  };
}

export interface PosOrderResult {
  success: boolean;
  posOrderId: string;
  posOrderNumber?: string;
  estimatedReadyTime?: string;
  error?: string;
}

export interface PosStatusUpdate {
  posOrderId: string;
  status: OrderStatus;
  timestamp: string;
  metadata?: Record<string, unknown>;
}

export interface PosMenuMapping {
  marcosSku: string;
  posItemId: string;
  posModifierGroupIds?: Record<string, string>;
  posModifierIds?: Record<string, string>;
}

export interface PosConnectionStatus {
  connected: boolean;
  latencyMs: number;
  error?: string;
}

export interface PosMenuItem {
  posItemId: string;
  name: string;
  price?: number;
  category?: string;
  modifierGroups?: PosMenuItemModifierGroup[];
}

export interface PosMenuItemModifierGroup {
  posModifierGroupId: string;
  name: string;
  modifiers: PosMenuItemModifier[];
}

export interface PosMenuItemModifier {
  posModifierId: string;
  name: string;
  price?: number;
}
