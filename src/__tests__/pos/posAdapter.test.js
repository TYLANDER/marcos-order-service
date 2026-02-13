/**
 * POS Adapter Interface & Factory Tests
 *
 * Validates:
 * - Factory resolves registered providers
 * - Factory throws PosProviderNotSupportedError for unknown providers
 * - MockAdapter implements all PosAdapter methods
 * - Error classification utilities work correctly
 */

// Import the factory (adapter self-registers on import)
const { getAdapter, registerAdapter } = require('../../pos/posAdapterFactory');
const { MockAdapter } = require('../../pos/adapters/mockAdapter');
const {
  PosProviderNotSupportedError,
  PosError,
  isRetryableError,
  isRetryableNetworkError,
} = require('../../pos/types');

describe('POS Adapter Factory', () => {
  it('should return an adapter for the "square" provider', () => {
    const adapter = getAdapter('square');
    expect(adapter).toBeDefined();
    expect(adapter.provider).toBe('square');
  });

  it('should throw PosProviderNotSupportedError for unknown provider', () => {
    expect(() => getAdapter('unknown_pos')).toThrow(PosProviderNotSupportedError);
    expect(() => getAdapter('unknown_pos')).toThrow("POS provider 'unknown_pos' is not supported");
  });

  it('should allow registering a custom adapter', () => {
    const customAdapter = {
      provider: 'toast',
      pushOrder: jest.fn(),
      testConnection: jest.fn(),
      getMenu: jest.fn(),
      handleCallback: jest.fn(),
    };

    registerAdapter('toast', () => customAdapter);
    const adapter = getAdapter('toast');
    expect(adapter).toBe(customAdapter);
    expect(adapter.provider).toBe('toast');
  });
});

describe('MockAdapter', () => {
  let adapter;
  const mockConfig = {
    storeId: 'store_001',
    provider: 'square',
    enabled: true,
    credentials: { squareAccessToken: 'test_token', squareLocationId: 'loc_001' },
    menuMappings: [],
    settings: {
      autoAcceptOrders: true,
      syncMenuOnPush: false,
      retryPolicy: { maxAttempts: 3, backoffMs: [1000, 5000, 30000] },
    },
  };

  const mockOrder = {
    id: 'order_123',
    orderNumber: 'MP-1234',
    storeId: 'store_001',
    orderType: 'delivery',
    status: 'confirmed',
    items: [
      {
        id: 'item_1',
        menuItemId: 'PIZ-PEPP-LG',
        name: 'Large Pepperoni',
        quantity: 1,
        unitPrice: 1299,
        totalPrice: 1299,
      },
    ],
    subtotal: 1299,
    taxAmount: 100,
    deliveryFee: 399,
    serviceFee: 0,
    tipAmount: 200,
    discountAmount: 0,
    totalAmount: 1998,
    paymentStatus: 'succeeded',
    source: 'web',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  beforeEach(() => {
    adapter = new MockAdapter();
  });

  it('should implement pushOrder', async () => {
    const result = await adapter.pushOrder(mockOrder, mockConfig);
    expect(result).toBeDefined();
    expect(result.success).toBe(true);
    expect(result.posOrderId).toBe('mock_order_123');
    expect(result.posOrderNumber).toBe('MOCK-MP-1234');
    expect(result.estimatedReadyTime).toBeDefined();
  });

  it('should implement testConnection', async () => {
    const result = await adapter.testConnection(mockConfig);
    expect(result).toBeDefined();
    expect(result.connected).toBe(true);
    expect(typeof result.latencyMs).toBe('number');
  });

  it('should implement getMenu', async () => {
    const result = await adapter.getMenu(mockConfig);
    expect(Array.isArray(result)).toBe(true);
    expect(result.length).toBeGreaterThan(0);
    expect(result[0]).toHaveProperty('posItemId');
    expect(result[0]).toHaveProperty('name');
  });

  it('should implement handleCallback', async () => {
    const result = await adapter.handleCallback({ posOrderId: 'sq_order_1' });
    expect(result).toBeDefined();
    expect(result.posOrderId).toBe('sq_order_1');
    expect(result.status).toBe('completed');
    expect(result.timestamp).toBeDefined();
  });

  it('should return null from handleCallback for invalid payload', async () => {
    const result = await adapter.handleCallback({});
    expect(result).toBeNull();
  });
});

describe('POS Error Types', () => {
  it('should create PosError with correct properties', () => {
    const originalError = new Error('network failure');
    const error = new PosError('Square API failed', 'square', true, 503, originalError);

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('PosError');
    expect(error.message).toBe('Square API failed');
    expect(error.provider).toBe('square');
    expect(error.isRetryable).toBe(true);
    expect(error.statusCode).toBe(503);
    expect(error.originalError).toBe(originalError);
  });

  it('should create non-retryable PosError', () => {
    const error = new PosError('Authentication failed', 'square', false, 401);
    expect(error.isRetryable).toBe(false);
    expect(error.statusCode).toBe(401);
  });
});

describe('isRetryableError', () => {
  it('should classify 500 as retryable', () => {
    expect(isRetryableError(500)).toBe(true);
  });

  it('should classify 502 as retryable', () => {
    expect(isRetryableError(502)).toBe(true);
  });

  it('should classify 503 as retryable', () => {
    expect(isRetryableError(503)).toBe(true);
  });

  it('should classify 504 as retryable', () => {
    expect(isRetryableError(504)).toBe(true);
  });

  it('should classify 401 as NOT retryable', () => {
    expect(isRetryableError(401)).toBe(false);
  });

  it('should classify 403 as NOT retryable', () => {
    expect(isRetryableError(403)).toBe(false);
  });

  it('should classify 422 as NOT retryable', () => {
    expect(isRetryableError(422)).toBe(false);
  });

  it('should classify 200 as NOT retryable', () => {
    expect(isRetryableError(200)).toBe(false);
  });
});

describe('isRetryableNetworkError', () => {
  it('should classify ECONNREFUSED as retryable', () => {
    expect(isRetryableNetworkError('ECONNREFUSED')).toBe(true);
  });

  it('should classify ETIMEDOUT as retryable', () => {
    expect(isRetryableNetworkError('ETIMEDOUT')).toBe(true);
  });

  it('should classify ECONNRESET as retryable', () => {
    expect(isRetryableNetworkError('ECONNRESET')).toBe(true);
  });

  it('should classify EPIPE as retryable', () => {
    expect(isRetryableNetworkError('EPIPE')).toBe(true);
  });

  it('should classify ENOTFOUND as NOT retryable', () => {
    expect(isRetryableNetworkError('ENOTFOUND')).toBe(false);
  });

  it('should classify empty string as NOT retryable', () => {
    expect(isRetryableNetworkError('')).toBe(false);
  });
});
