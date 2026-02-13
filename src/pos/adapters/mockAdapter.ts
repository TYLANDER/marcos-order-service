/**
 * Mock POS Adapter
 *
 * In-memory adapter for testing and development.
 * Implements the full PosAdapter interface with predictable responses.
 */

import {
  PosAdapter,
  PosConnectionStatus,
  PosMenuItem,
  PosOrderResult,
  PosStatusUpdate,
  StorePosConfig,
  Order,
} from '../../types/shared';
import { registerAdapter } from '../posAdapterFactory';

export class MockAdapter implements PosAdapter {
  readonly provider = 'square' as const;

  async pushOrder(order: Order, _config: StorePosConfig): Promise<PosOrderResult> {
    return {
      success: true,
      posOrderId: `mock_${order.id}`,
      posOrderNumber: `MOCK-${order.orderNumber}`,
      estimatedReadyTime: new Date(Date.now() + 20 * 60 * 1000).toISOString(),
    };
  }

  async testConnection(_config: StorePosConfig): Promise<PosConnectionStatus> {
    return {
      connected: true,
      latencyMs: 5,
    };
  }

  async getMenu(_config: StorePosConfig): Promise<PosMenuItem[]> {
    return [
      {
        posItemId: 'mock_item_1',
        name: 'Mock Pepperoni Pizza',
        price: 1299,
        category: 'Pizza',
        modifierGroups: [
          {
            posModifierGroupId: 'mock_mod_group_1',
            name: 'Toppings',
            modifiers: [
              { posModifierId: 'mock_mod_1', name: 'Pepperoni', price: 0 },
              { posModifierId: 'mock_mod_2', name: 'Mushrooms', price: 150 },
            ],
          },
        ],
      },
    ];
  }

  async handleCallback(payload: unknown): Promise<PosStatusUpdate | null> {
    const data = payload as Record<string, unknown>;
    if (!data || !data.posOrderId) {
      return null;
    }
    return {
      posOrderId: data.posOrderId as string,
      status: 'completed',
      timestamp: new Date().toISOString(),
    };
  }
}

// Self-register with the factory
registerAdapter('square', () => new MockAdapter());
