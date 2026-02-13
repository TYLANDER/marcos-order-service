/**
 * POS Admin API Route Tests
 *
 * Tests for the admin endpoints in posRoutes.ts:
 * - GET /stores/:storeId/config - Read store POS configuration
 * - PUT /stores/:storeId/config - Save store POS configuration
 * - GET /stores/:storeId/menu-mappings - Read menu mappings
 * - PUT /stores/:storeId/menu-mappings - Update menu mappings
 * - POST /:provider/test-connection - Test POS connectivity
 * - POST /sync-menu/:storeId - Generate menu mappings
 *
 * Uses supertest to test routes through Express.
 */

// Mock all dependencies to avoid real DB/Redis/RabbitMQ connections
jest.mock('../../pos/posService', () => ({
  getStorePosConfig: jest.fn(),
  saveStorePosConfig: jest.fn(),
  pushOrderToPos: jest.fn(),
}));

jest.mock('../../pos/menuMapper', () => ({
  getMappings: jest.fn(),
  saveMappings: jest.fn(),
  generateMappings: jest.fn(),
}));

jest.mock('../../pos/posAdapterFactory', () => ({
  getAdapter: jest.fn(),
}));

jest.mock('../../pos/posWebhookController', () => ({
  __esModule: true,
  default: {
    handleWebhook: jest.fn((_req, res) => res.status(200).json({ received: true })),
  },
}));

jest.mock('../../utils/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
}));

jest.mock('../../db/connection', () => ({
  query: jest.fn(),
}));

jest.mock('../../utils/redis', () => ({
  getRedis: jest.fn(() => ({
    exists: jest.fn(),
    setEx: jest.fn(),
  })),
  connectRedis: jest.fn(),
}));

jest.mock('../../events/eventBus', () => ({
  eventBus: {
    subscribe: jest.fn(),
    publish: jest.fn(),
  },
}));

jest.mock('../../services/orderService', () => ({
  __esModule: true,
  default: {
    getOrderById: jest.fn(),
    getOrderByPosOrderId: jest.fn(),
    updateOrderStatus: jest.fn(),
  },
}));

// Mock jsonwebtoken to control auth behavior
jest.mock('jsonwebtoken', () => ({
  verify: jest.fn(),
}));

const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const { getStorePosConfig, saveStorePosConfig } = require('../../pos/posService');
const { getMappings, saveMappings, generateMappings } = require('../../pos/menuMapper');
const { getAdapter } = require('../../pos/posAdapterFactory');
const { PosProviderNotSupportedError } = require('../../pos/types');

// Create a test app that mounts posRoutes
let app;

function createApp() {
  const testApp = express();
  // Import posRoutes fresh for each test app
  const posRoutes = require('../../routes/posRoutes').default;
  testApp.use('/api/v1/pos', posRoutes);
  return testApp;
}

// Valid admin JWT token for tests
const ADMIN_TOKEN = 'valid-admin-token';
const NON_ADMIN_TOKEN = 'valid-user-token';

describe('POS Admin API Routes', () => {
  beforeAll(() => {
    app = createApp();
  });

  beforeEach(() => {
    jest.clearAllMocks();

    // Default: admin token is valid with admin role
    jwt.verify.mockImplementation((token) => {
      if (token === ADMIN_TOKEN) {
        return { id: 'admin_1', email: 'admin@marcos.com', role: 'admin' };
      }
      if (token === NON_ADMIN_TOKEN) {
        return { id: 'user_1', email: 'user@marcos.com', role: 'user' };
      }
      throw new Error('Invalid token');
    });
  });

  // ─────────────────────────────────────────────────────────────────
  // Authentication tests
  // ─────────────────────────────────────────────────────────────────

  describe('Authentication', () => {
    it('returns 401 when no auth token is provided', async () => {
      const res = await request(app).get('/api/v1/pos/stores/store_1/config');
      expect(res.status).toBe(401);
      expect(res.body.message).toContain('Authentication required');
    });

    it('returns 403 when non-admin user accesses admin routes', async () => {
      const res = await request(app)
        .get('/api/v1/pos/stores/store_1/config')
        .set('Authorization', `Bearer ${NON_ADMIN_TOKEN}`);
      expect(res.status).toBe(403);
      expect(res.body.message).toContain('Insufficient permissions');
    });
  });

  // ─────────────────────────────────────────────────────────────────
  // GET /stores/:storeId/config
  // ─────────────────────────────────────────────────────────────────

  describe('GET /stores/:storeId/config', () => {
    it('returns store POS config without credentials', async () => {
      getStorePosConfig.mockResolvedValue({
        storeId: 'store_1',
        provider: 'square',
        enabled: true,
        credentials: { accessToken: 'sq_secret_123' },
        menuMappings: [],
        settings: {
          autoAcceptOrders: false,
          syncMenuOnPush: false,
          retryPolicy: { maxAttempts: 3, backoffMs: [1000, 5000, 30000] },
        },
      });

      const res = await request(app)
        .get('/api/v1/pos/stores/store_1/config')
        .set('Authorization', `Bearer ${ADMIN_TOKEN}`);

      expect(res.status).toBe(200);
      expect(res.body.storeId).toBe('store_1');
      expect(res.body.provider).toBe('square');
      expect(res.body.enabled).toBe(true);
      // Credentials should NOT be in the response
      expect(res.body.credentials).toBeUndefined();
      expect(res.body.hasCredentials).toBe(true);
    });

    it('returns 404 when store has no POS config', async () => {
      getStorePosConfig.mockResolvedValue(null);

      const res = await request(app)
        .get('/api/v1/pos/stores/store_no_pos/config')
        .set('Authorization', `Bearer ${ADMIN_TOKEN}`);

      expect(res.status).toBe(404);
      expect(res.body.error).toContain('No POS configuration');
    });

    it('returns 500 on database error', async () => {
      getStorePosConfig.mockRejectedValue(new Error('DB connection lost'));

      const res = await request(app)
        .get('/api/v1/pos/stores/store_1/config')
        .set('Authorization', `Bearer ${ADMIN_TOKEN}`);

      expect(res.status).toBe(500);
      expect(res.body.error).toContain('Failed to fetch');
    });
  });

  // ─────────────────────────────────────────────────────────────────
  // PUT /stores/:storeId/config
  // ─────────────────────────────────────────────────────────────────

  describe('PUT /stores/:storeId/config', () => {
    it('saves store POS configuration', async () => {
      saveStorePosConfig.mockResolvedValue(undefined);

      const res = await request(app)
        .put('/api/v1/pos/stores/store_1/config')
        .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
        .send({
          provider: 'square',
          enabled: true,
          credentials: { accessToken: 'sq_test_123' },
          settings: {
            autoAcceptOrders: false,
            syncMenuOnPush: true,
          },
        });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.storeId).toBe('store_1');
      expect(res.body.provider).toBe('square');

      expect(saveStorePosConfig).toHaveBeenCalledWith('store_1', {
        provider: 'square',
        enabled: true,
        credentials: { accessToken: 'sq_test_123' },
        settings: {
          autoAcceptOrders: false,
          syncMenuOnPush: true,
          retryPolicy: { maxAttempts: 3, backoffMs: [1000, 5000, 30000] },
        },
      });
    });

    it('returns 400 when provider is missing', async () => {
      const res = await request(app)
        .put('/api/v1/pos/stores/store_1/config')
        .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
        .send({ enabled: true });

      expect(res.status).toBe(400);
      expect(res.body.error).toContain('provider is required');
    });

    it('returns 400 when enabled is not a boolean', async () => {
      const res = await request(app)
        .put('/api/v1/pos/stores/store_1/config')
        .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
        .send({ provider: 'square', enabled: 'yes' });

      expect(res.status).toBe(400);
      expect(res.body.error).toContain('enabled must be a boolean');
    });

    it('uses default settings when not provided', async () => {
      saveStorePosConfig.mockResolvedValue(undefined);

      await request(app)
        .put('/api/v1/pos/stores/store_1/config')
        .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
        .send({ provider: 'square', enabled: false });

      expect(saveStorePosConfig).toHaveBeenCalledWith(
        'store_1',
        expect.objectContaining({
          settings: {
            autoAcceptOrders: false,
            syncMenuOnPush: false,
            retryPolicy: { maxAttempts: 3, backoffMs: [1000, 5000, 30000] },
          },
        })
      );
    });
  });

  // ─────────────────────────────────────────────────────────────────
  // GET /stores/:storeId/menu-mappings
  // ─────────────────────────────────────────────────────────────────

  describe('GET /stores/:storeId/menu-mappings', () => {
    it('returns menu mappings for a store', async () => {
      getMappings.mockResolvedValue([
        { marcosSku: 'PIZ-PEPP-LG', posItemId: 'SQ_VAR_001' },
        { marcosSku: 'DRK-COKE', posItemId: 'SQ_VAR_COKE' },
      ]);

      const res = await request(app)
        .get('/api/v1/pos/stores/store_1/menu-mappings')
        .set('Authorization', `Bearer ${ADMIN_TOKEN}`);

      expect(res.status).toBe(200);
      expect(res.body.storeId).toBe('store_1');
      expect(res.body.mappings).toHaveLength(2);
      expect(res.body.count).toBe(2);
    });

    it('returns empty array when no mappings exist', async () => {
      getMappings.mockResolvedValue([]);

      const res = await request(app)
        .get('/api/v1/pos/stores/store_new/menu-mappings')
        .set('Authorization', `Bearer ${ADMIN_TOKEN}`);

      expect(res.status).toBe(200);
      expect(res.body.mappings).toEqual([]);
      expect(res.body.count).toBe(0);
    });
  });

  // ─────────────────────────────────────────────────────────────────
  // PUT /stores/:storeId/menu-mappings
  // ─────────────────────────────────────────────────────────────────

  describe('PUT /stores/:storeId/menu-mappings', () => {
    it('saves menu mappings for a store', async () => {
      saveMappings.mockResolvedValue(undefined);

      const mappings = [
        { marcosSku: 'PIZ-PEPP-LG', posItemId: 'SQ_VAR_001' },
        { marcosSku: 'DRK-COKE', posItemId: 'SQ_VAR_COKE' },
      ];

      const res = await request(app)
        .put('/api/v1/pos/stores/store_1/menu-mappings')
        .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
        .send({ mappings });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.count).toBe(2);

      expect(saveMappings).toHaveBeenCalledWith('store_1', mappings);
    });

    it('returns 400 when mappings is not an array', async () => {
      const res = await request(app)
        .put('/api/v1/pos/stores/store_1/menu-mappings')
        .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
        .send({ mappings: 'not-an-array' });

      expect(res.status).toBe(400);
      expect(res.body.error).toContain('mappings must be an array');
    });

    it('returns 400 when a mapping is missing required fields', async () => {
      const res = await request(app)
        .put('/api/v1/pos/stores/store_1/menu-mappings')
        .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
        .send({ mappings: [{ marcosSku: 'PIZ-PEPP-LG' }] });

      expect(res.status).toBe(400);
      expect(res.body.error).toContain('marcosSku and posItemId');
    });
  });

  // ─────────────────────────────────────────────────────────────────
  // POST /:provider/test-connection
  // ─────────────────────────────────────────────────────────────────

  describe('POST /:provider/test-connection', () => {
    it('tests POS connection successfully', async () => {
      const mockAdapter = {
        provider: 'square',
        testConnection: jest.fn().mockResolvedValue({
          connected: true,
          latencyMs: 42,
        }),
      };
      getAdapter.mockReturnValue(mockAdapter);

      const res = await request(app)
        .post('/api/v1/pos/square/test-connection')
        .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
        .send({ credentials: { accessToken: 'sq_test_123' } });

      expect(res.status).toBe(200);
      expect(res.body.connected).toBe(true);
      expect(res.body.latencyMs).toBe(42);

      expect(mockAdapter.testConnection).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'square',
          credentials: { accessToken: 'sq_test_123' },
        })
      );
    });

    it('returns connection failure from adapter', async () => {
      const mockAdapter = {
        provider: 'square',
        testConnection: jest.fn().mockResolvedValue({
          connected: false,
          latencyMs: 0,
          error: 'Invalid access token',
        }),
      };
      getAdapter.mockReturnValue(mockAdapter);

      const res = await request(app)
        .post('/api/v1/pos/square/test-connection')
        .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
        .send({ credentials: { accessToken: 'bad_token' } });

      expect(res.status).toBe(200);
      expect(res.body.connected).toBe(false);
      expect(res.body.error).toBe('Invalid access token');
    });

    it('returns 400 for unsupported provider', async () => {
      getAdapter.mockImplementation(() => {
        throw new PosProviderNotSupportedError('unknown_provider');
      });

      const res = await request(app)
        .post('/api/v1/pos/unknown_provider/test-connection')
        .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
        .send({});

      expect(res.status).toBe(400);
      expect(res.body.error).toContain('Unsupported POS provider');
    });

    it('returns 500 on unexpected adapter error', async () => {
      getAdapter.mockReturnValue({
        testConnection: jest.fn().mockRejectedValue(new Error('Network failure')),
      });

      const res = await request(app)
        .post('/api/v1/pos/square/test-connection')
        .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
        .send({ credentials: {} });

      expect(res.status).toBe(500);
      expect(res.body.connected).toBe(false);
      expect(res.body.error).toBe('Network failure');
    });
  });

  // ─────────────────────────────────────────────────────────────────
  // POST /sync-menu/:storeId
  // ─────────────────────────────────────────────────────────────────

  describe('POST /sync-menu/:storeId', () => {
    const sanityMenu = [
      { sku: 'PIZ-PEPP-LG', name: 'Pepperoni Pizza' },
      { sku: 'DRK-COKE', name: 'Coke' },
    ];

    const squareCatalog = [
      {
        id: 'SQ_ITEM_1',
        type: 'ITEM',
        itemData: {
          name: 'Pepperoni Pizza',
          variations: [{ id: 'SQ_VAR_001', itemVariationData: { name: 'Large' } }],
        },
      },
      {
        id: 'SQ_ITEM_2',
        type: 'ITEM',
        itemData: {
          name: 'Coke',
          variations: [{ id: 'SQ_VAR_COKE', itemVariationData: { name: 'Regular' } }],
        },
      },
    ];

    it('generates menu mappings without saving', async () => {
      generateMappings.mockReturnValue({
        mapped: [
          { marcosSku: 'PIZ-PEPP-LG', posItemId: 'SQ_VAR_001' },
          { marcosSku: 'DRK-COKE', posItemId: 'SQ_VAR_COKE' },
        ],
        unmapped: [],
      });

      const res = await request(app)
        .post('/api/v1/pos/sync-menu/store_1')
        .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
        .send({ sanityMenu, squareCatalog });

      expect(res.status).toBe(200);
      expect(res.body.mapped).toHaveLength(2);
      expect(res.body.unmapped).toHaveLength(0);
      expect(res.body.saved).toBe(false);

      expect(generateMappings).toHaveBeenCalledWith('store_1', sanityMenu, squareCatalog);
      expect(saveMappings).not.toHaveBeenCalled();
    });

    it('generates and saves menu mappings when save=true', async () => {
      generateMappings.mockReturnValue({
        mapped: [{ marcosSku: 'PIZ-PEPP-LG', posItemId: 'SQ_VAR_001' }],
        unmapped: ['DRK-COKE'],
      });
      saveMappings.mockResolvedValue(undefined);

      const res = await request(app)
        .post('/api/v1/pos/sync-menu/store_1')
        .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
        .send({ sanityMenu, squareCatalog, save: true });

      expect(res.status).toBe(200);
      expect(res.body.saved).toBe(true);
      expect(res.body.mapped).toHaveLength(1);
      expect(res.body.unmapped).toContain('DRK-COKE');

      expect(saveMappings).toHaveBeenCalledWith('store_1', [
        { marcosSku: 'PIZ-PEPP-LG', posItemId: 'SQ_VAR_001' },
      ]);
    });

    it('does not save when save=true but no mappings generated', async () => {
      generateMappings.mockReturnValue({
        mapped: [],
        unmapped: ['PIZ-PEPP-LG', 'DRK-COKE'],
      });

      const res = await request(app)
        .post('/api/v1/pos/sync-menu/store_1')
        .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
        .send({ sanityMenu, squareCatalog, save: true });

      expect(res.status).toBe(200);
      expect(res.body.saved).toBe(true);
      expect(res.body.mapped).toHaveLength(0);
      expect(saveMappings).not.toHaveBeenCalled();
    });

    it('returns 400 when sanityMenu is missing', async () => {
      const res = await request(app)
        .post('/api/v1/pos/sync-menu/store_1')
        .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
        .send({ squareCatalog });

      expect(res.status).toBe(400);
      expect(res.body.error).toContain('sanityMenu must be an array');
    });

    it('returns 400 when squareCatalog is missing', async () => {
      const res = await request(app)
        .post('/api/v1/pos/sync-menu/store_1')
        .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
        .send({ sanityMenu });

      expect(res.status).toBe(400);
      expect(res.body.error).toContain('squareCatalog must be an array');
    });
  });

  // ─────────────────────────────────────────────────────────────────
  // Health check
  // ─────────────────────────────────────────────────────────────────

  describe('GET /health', () => {
    it('returns health status with all endpoint info', async () => {
      const res = await request(app).get('/api/v1/pos/health');

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('OK');
      expect(res.body.endpoints).toHaveProperty('storeConfig');
      expect(res.body.endpoints).toHaveProperty('menuMappings');
      expect(res.body.endpoints).toHaveProperty('testConnection');
      expect(res.body.endpoints).toHaveProperty('syncMenu');
    });
  });
});
