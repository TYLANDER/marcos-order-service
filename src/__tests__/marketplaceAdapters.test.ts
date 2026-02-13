/**
 * Marketplace Adapter Tests
 *
 * Tests for each marketplace adapter's signature verification and order normalization.
 */

import crypto from 'crypto';

// ============================================
// Mock setup
// ============================================

jest.mock('../utils/logger', () => ({
  default: { info: jest.fn(), error: jest.fn(), warn: jest.fn() },
  __esModule: true,
}));

// ============================================
// DoorDash Adapter
// ============================================
describe('DoorDash Adapter', () => {
  const { doordashAdapter } = require('../adapters/marketplace/doordashAdapter');

  describe('verifySignature', () => {
    it('should verify valid HMAC-SHA256 signature', () => {
      const secret = 'dd_test_secret';
      const rawBody = Buffer.from('{"order_id":"dd_123"}');
      const signature = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');

      expect(doordashAdapter.verifySignature(rawBody, signature, secret)).toBe(true);
    });

    it('should reject invalid signature', () => {
      const rawBody = Buffer.from('payload');
      expect(doordashAdapter.verifySignature(rawBody, 'a'.repeat(64), 'secret')).toBe(false);
    });
  });

  describe('normalizeOrder', () => {
    it('should normalize DoorDash order payload', () => {
      const doordashPayload = {
        order_id: 'dd_order_123',
        store_id: 'store_ext_1',
        order_type: 'delivery',
        items: [
          {
            id: 'dd_item_1',
            merchant_item_id: 'menu_item_1',
            name: 'Large Pepperoni',
            quantity: 1,
            price: 1499,
            special_instructions: 'Extra cheese',
            options: [{ name: 'Extra Cheese', price: 200, category: 'Topping' }],
          },
        ],
        customer: {
          first_name: 'Jane',
          last_name: 'Smith',
          phone_number: '+15551234567',
          email: 'jane@example.com',
        },
        delivery_address: {
          street: '456 Oak Ave',
          unit: 'Apt 2B',
          city: 'Toledo',
          state: 'OH',
          zip_code: '43604',
          lat: 41.6528,
          lng: -83.5379,
        },
        subtotal: 1499,
        tax: 112,
        delivery_fee: 299,
        tip: 0,
        total: 1910,
        special_instructions: 'Ring doorbell',
      };

      const normalized = doordashAdapter.normalizeOrder(doordashPayload, 'internal_store_1');

      expect(normalized.orderType).toBe('delivery');
      expect(normalized.storeId).toBe('internal_store_1');
      expect(normalized.items).toHaveLength(1);
      expect(normalized.items[0].externalItemId).toBe('dd_item_1');
      expect(normalized.items[0].menuItemId).toBe('menu_item_1');
      expect(normalized.items[0].name).toBe('Large Pepperoni');
      expect(normalized.items[0].quantity).toBe(1);
      expect(normalized.items[0].unitPrice).toBe(1499);
      expect(normalized.customer.name).toBe('Jane Smith');
      expect(normalized.customer.phone).toBe('+15551234567');
      expect(normalized.customer.email).toBe('jane@example.com');
      expect(normalized.deliveryAddress?.street1).toBe('456 Oak Ave');
      expect(normalized.deliveryAddress?.street2).toBe('Apt 2B');
      expect(normalized.deliveryAddress?.city).toBe('Toledo');
      expect(normalized.deliveryAddress?.zipCode).toBe('43604');
      expect(normalized.totalAmount).toBe(1910);
      expect(normalized.subtotal).toBe(1499);
      expect(normalized.taxAmount).toBe(112);
      expect(normalized.deliveryFee).toBe(299);
      expect(normalized.specialInstructions).toBe('Ring doorbell');
      expect(normalized.marketplaceMetadata.provider).toBe('doordash');
      expect(normalized.marketplaceMetadata.externalOrderId).toBe('dd_order_123');
    });

    it('should handle pickup orders', () => {
      const pickupPayload = {
        order_id: 'dd_pickup_1',
        store_id: 'store_1',
        order_type: 'pickup',
        items: [],
        customer: { first_name: 'John', last_name: 'Doe' },
        subtotal: 0,
        tax: 0,
        delivery_fee: 0,
        tip: 0,
        total: 0,
      };

      const normalized = doordashAdapter.normalizeOrder(pickupPayload, 'store_1');

      expect(normalized.orderType).toBe('pickup');
      expect(normalized.deliveryAddress).toBeUndefined();
    });
  });
});

// ============================================
// UberEats Adapter
// ============================================
describe('UberEats Adapter', () => {
  const { ubereatsAdapter } = require('../adapters/marketplace/ubereatsAdapter');

  describe('verifySignature', () => {
    it('should verify valid HMAC-SHA256 signature', () => {
      const secret = 'uber_test_secret';
      const rawBody = Buffer.from('{"id":"ue_123"}');
      const signature = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');

      expect(ubereatsAdapter.verifySignature(rawBody, signature, secret)).toBe(true);
    });
  });

  describe('normalizeOrder', () => {
    it('should normalize UberEats order payload', () => {
      const uberPayload = {
        id: 'ue_order_456',
        store: { id: 'uber_store_1' },
        type: 'DELIVERY',
        cart: {
          items: [
            {
              id: 'ue_item_1',
              external_id: 'menu_item_pizza_1',
              title: 'Medium Hawaiian',
              quantity: 2,
              price: { unit_price: { amount: 1299 } },
              selected_modifier_groups: [],
            },
          ],
        },
        eater: {
          first_name: 'Bob',
          last_name: 'Jones',
          phone: '+15559876543',
        },
        dropoff: {
          address: {
            address1: '789 Pine Rd',
            city: 'Toledo',
            region: 'OH',
            postal_code: '43604',
          },
          latitude: 41.6528,
          longitude: -83.5379,
        },
        pricing: {
          subtotal: 2598,
          tax: 195,
          delivery_fee: 399,
          tip: 0,
          total: 3192,
        },
      };

      const normalized = ubereatsAdapter.normalizeOrder(uberPayload, 'internal_store_1');

      expect(normalized.storeId).toBe('internal_store_1');
      expect(normalized.orderType).toBe('delivery');
      expect(normalized.items).toHaveLength(1);
      expect(normalized.items[0].menuItemId).toBe('menu_item_pizza_1');
      expect(normalized.items[0].name).toBe('Medium Hawaiian');
      expect(normalized.items[0].quantity).toBe(2);
      expect(normalized.customer.name).toBe('Bob Jones');
      expect(normalized.totalAmount).toBe(3192);
      expect(normalized.marketplaceMetadata.provider).toBe('ubereats');
      expect(normalized.marketplaceMetadata.externalOrderId).toBe('ue_order_456');
    });
  });
});

// ============================================
// Grubhub Adapter
// ============================================
describe('Grubhub Adapter', () => {
  const { grubhubAdapter } = require('../adapters/marketplace/grubhubAdapter');

  describe('normalizeOrder', () => {
    it('should normalize Grubhub order payload', () => {
      const grubhubPayload = {
        order_id: 'gh_order_789',
        restaurant_id: 'gh_store_1',
        fulfillment_type: 'delivery',
        line_items: [
          {
            id: 'gh_item_1',
            external_id: 'menu_wings_1',
            name: 'Buffalo Wings',
            quantity: 1,
            unit_price: 899,
            notes: 'Extra sauce',
            modifiers: [],
          },
        ],
        diner: {
          name: 'Alice Brown',
          phone: '+15557654321',
          email: 'alice@example.com',
        },
        delivery_info: {
          address_line_1: '321 Elm St',
          city: 'Toledo',
          state: 'OH',
          zip: '43604',
        },
        amounts: {
          subtotal: 899,
          tax: 67,
          delivery_fee: 199,
          tip: 0,
          total: 1165,
        },
      };

      const normalized = grubhubAdapter.normalizeOrder(grubhubPayload, 'internal_store_1');

      expect(normalized.storeId).toBe('internal_store_1');
      expect(normalized.items[0].name).toBe('Buffalo Wings');
      expect(normalized.customer.name).toBe('Alice Brown');
      expect(normalized.totalAmount).toBe(1165);
      expect(normalized.marketplaceMetadata.provider).toBe('grubhub');
      expect(normalized.marketplaceMetadata.externalOrderId).toBe('gh_order_789');
    });
  });
});

// ============================================
// Google Adapter
// ============================================
describe('Google Adapter', () => {
  const { googleAdapter } = require('../adapters/marketplace/googleAdapter');

  describe('normalizeOrder', () => {
    it('should normalize Google order payload', () => {
      const googlePayload = {
        order_id: 'google_order_101',
        merchant_id: 'google_store_1',
        fulfillment_type: 'DELIVERY',
        line_items: [
          {
            item_id: 'g_item_1',
            merchant_item_id: 'menu_bread_1',
            name: 'Cheesy Bread',
            quantity: 1,
            unit_price: 699,
            notes: '',
            add_ons: [],
          },
        ],
        buyer_info: {
          display_name: 'Carol White',
          phone_number: '+15553214567',
          email: 'carol@example.com',
        },
        delivery_address: {
          street_address: '555 Market St',
          locality: 'Toledo',
          region: 'OH',
          postal_code: '43604',
          latitude: 41.6528,
          longitude: -83.5379,
        },
        price_summary: {
          subtotal_amount: 699,
          tax_amount: 52,
          delivery_fee: 149,
          gratuity: 0,
          total_amount: 900,
        },
      };

      const normalized = googleAdapter.normalizeOrder(googlePayload, 'internal_store_1');

      expect(normalized.storeId).toBe('internal_store_1');
      expect(normalized.items[0].name).toBe('Cheesy Bread');
      expect(normalized.customer.name).toBe('Carol White');
      expect(normalized.totalAmount).toBe(900);
      expect(normalized.marketplaceMetadata.provider).toBe('google');
      expect(normalized.marketplaceMetadata.externalOrderId).toBe('google_order_101');
    });

    it('should handle PICKUP fulfillment type', () => {
      const pickupPayload = {
        order_id: 'google_pickup_1',
        merchant_id: 'store_1',
        fulfillment_type: 'PICKUP',
        line_items: [],
        buyer_info: { display_name: 'Test User' },
        price_summary: {
          subtotal_amount: 0,
          tax_amount: 0,
          delivery_fee: 0,
          gratuity: 0,
          total_amount: 0,
        },
      };

      const normalized = googleAdapter.normalizeOrder(pickupPayload, 'store_1');

      expect(normalized.orderType).toBe('pickup');
    });
  });
});

// ============================================
// Adapter Registry
// ============================================
describe('Adapter Registry', () => {
  const { getMarketplaceAdapter, SUPPORTED_PROVIDERS } = require('../adapters/marketplace');

  it('should return adapters for all supported providers', () => {
    for (const provider of SUPPORTED_PROVIDERS) {
      const adapter = getMarketplaceAdapter(provider);
      expect(adapter).toBeDefined();
      expect(adapter.verifySignature).toBeDefined();
      expect(adapter.normalizeOrder).toBeDefined();
    }
  });

  it('should return undefined for unsupported provider', () => {
    expect(getMarketplaceAdapter('unknown')).toBeUndefined();
  });

  it('should list all four marketplace providers', () => {
    expect(SUPPORTED_PROVIDERS).toContain('doordash');
    expect(SUPPORTED_PROVIDERS).toContain('ubereats');
    expect(SUPPORTED_PROVIDERS).toContain('grubhub');
    expect(SUPPORTED_PROVIDERS).toContain('google');
    expect(SUPPORTED_PROVIDERS).toHaveLength(4);
  });
});
