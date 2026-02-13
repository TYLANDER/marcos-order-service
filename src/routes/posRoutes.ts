/**
 * POS Routes
 *
 * Routes for POS integration:
 * - POST /api/v1/pos/webhooks/:provider - POS status callbacks (raw body for signature verification)
 * - GET/PUT /api/v1/pos/stores/:storeId/config - Store POS configuration
 * - GET/PUT /api/v1/pos/stores/:storeId/menu-mappings - Menu mappings
 * - POST /api/v1/pos/:provider/test-connection - Test POS connectivity
 * - POST /api/v1/pos/sync-menu/:storeId - Generate menu mappings
 *
 * IMPORTANT: Webhook routes require raw body for HMAC signature verification.
 * These routes are registered BEFORE body parsing middleware, following the
 * same pattern as webhookRoutes.ts for Stripe.
 * Admin routes use express.json() inline since the router is mounted with raw body.
 */

import { Router, Request, Response } from 'express';
import express from 'express';
import posWebhookController from '../pos/posWebhookController';
import { getStorePosConfig, saveStorePosConfig } from '../pos/posService';
import { getMappings, saveMappings, generateMappings } from '../pos/menuMapper';
import { getAdapter } from '../pos/posAdapterFactory';
import { PosProviderNotSupportedError } from '../pos/types';
import { authenticate, AuthenticatedRequest } from '../middleware/auth';
import logger from '../utils/logger';
import type { PosProvider, StorePosConfig } from '../types/shared';

const router = Router();

// JSON body parser for admin routes (since this router is mounted with raw body)
const jsonParser = express.json();

// Admin auth middleware: require admin role
const adminAuth = authenticate({ required: true, roles: ['admin'] });

// POS webhook endpoint - receives raw body for signature verification
// POST /api/v1/pos/webhooks/:provider
router.post('/webhooks/:provider', posWebhookController.handleWebhook);

// Health check for POS webhook endpoint
router.get('/health', (_req: Request, res: Response) => {
  res.json({
    status: 'OK',
    service: 'pos-integration',
    endpoints: {
      webhooks: '/api/v1/pos/webhooks/:provider',
      storeConfig: '/api/v1/pos/stores/:storeId/config',
      menuMappings: '/api/v1/pos/stores/:storeId/menu-mappings',
      testConnection: '/api/v1/pos/:provider/test-connection',
      syncMenu: '/api/v1/pos/sync-menu/:storeId',
    },
  });
});

// ============================================
// Admin routes
// ============================================

/**
 * GET /api/v1/pos/stores/:storeId/config
 * Retrieve a store's POS configuration.
 */
router.get('/stores/:storeId/config', adminAuth, async (req: Request, res: Response) => {
  try {
    const storeId = req.params.storeId as string;
    const config = await getStorePosConfig(storeId);

    if (!config) {
      res.status(404).json({ error: 'No POS configuration found for this store' });
      return;
    }

    // Strip credentials from response for security
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { credentials, ...safeConfig } = config;
    res.json({
      ...safeConfig,
      hasCredentials: Object.keys(config.credentials).length > 0,
    });
  } catch (error) {
    const err = error as Error;
    logger.error('Error fetching store POS config', {
      storeId: req.params.storeId,
      error: err.message,
    });
    res.status(500).json({ error: 'Failed to fetch POS configuration' });
  }
});

/**
 * PUT /api/v1/pos/stores/:storeId/config
 * Save or update a store's POS configuration.
 */
router.put(
  '/stores/:storeId/config',
  adminAuth,
  jsonParser,
  async (req: Request, res: Response) => {
    try {
      const storeId = req.params.storeId as string;
      const { provider, enabled, credentials, settings } = req.body;

      if (!provider) {
        res.status(400).json({ error: 'provider is required' });
        return;
      }

      if (typeof enabled !== 'boolean') {
        res.status(400).json({ error: 'enabled must be a boolean' });
        return;
      }

      const configData: Omit<StorePosConfig, 'storeId' | 'menuMappings'> = {
        provider,
        enabled,
        credentials: credentials || {},
        settings: {
          autoAcceptOrders: settings?.autoAcceptOrders ?? false,
          syncMenuOnPush: settings?.syncMenuOnPush ?? false,
          retryPolicy: settings?.retryPolicy ?? { maxAttempts: 3, backoffMs: [1000, 5000, 30000] },
        },
      };

      await saveStorePosConfig(storeId, configData);

      logger.info('POS config updated via admin API', {
        storeId,
        provider,
        enabled,
        updatedBy: (req as AuthenticatedRequest).user?.email,
      });

      res.json({ success: true, storeId, provider, enabled });
    } catch (error) {
      const err = error as Error;
      logger.error('Error saving store POS config', {
        storeId: req.params.storeId,
        error: err.message,
      });
      res.status(500).json({ error: 'Failed to save POS configuration' });
    }
  }
);

/**
 * GET /api/v1/pos/stores/:storeId/menu-mappings
 * Retrieve menu mappings for a store.
 */
router.get('/stores/:storeId/menu-mappings', adminAuth, async (req: Request, res: Response) => {
  try {
    const storeId = req.params.storeId as string;
    const mappings = await getMappings(storeId);
    res.json({ storeId, mappings, count: mappings.length });
  } catch (error) {
    const err = error as Error;
    logger.error('Error fetching menu mappings', {
      storeId: req.params.storeId,
      error: err.message,
    });
    res.status(500).json({ error: 'Failed to fetch menu mappings' });
  }
});

/**
 * PUT /api/v1/pos/stores/:storeId/menu-mappings
 * Update menu mappings for a store.
 */
router.put(
  '/stores/:storeId/menu-mappings',
  adminAuth,
  jsonParser,
  async (req: Request, res: Response) => {
    try {
      const storeId = req.params.storeId as string;
      const { mappings } = req.body;

      if (!Array.isArray(mappings)) {
        res.status(400).json({ error: 'mappings must be an array' });
        return;
      }

      // Validate each mapping has required fields
      for (const mapping of mappings) {
        if (!mapping.marcosSku || !mapping.posItemId) {
          res.status(400).json({ error: 'Each mapping must have marcosSku and posItemId' });
          return;
        }
      }

      await saveMappings(storeId, mappings);

      logger.info('Menu mappings updated via admin API', {
        storeId,
        count: mappings.length,
        updatedBy: (req as AuthenticatedRequest).user?.email,
      });

      res.json({ success: true, storeId, count: mappings.length });
    } catch (error) {
      const err = error as Error;
      logger.error('Error saving menu mappings', {
        storeId: req.params.storeId,
        error: err.message,
      });
      res.status(500).json({ error: 'Failed to save menu mappings' });
    }
  }
);

/**
 * POST /api/v1/pos/:provider/test-connection
 * Test connectivity to a POS provider using provided credentials.
 */
router.post(
  '/:provider/test-connection',
  adminAuth,
  jsonParser,
  async (req: Request, res: Response) => {
    try {
      const provider = req.params.provider as PosProvider;

      let adapter;
      try {
        adapter = getAdapter(provider);
      } catch (err) {
        if (err instanceof PosProviderNotSupportedError) {
          res.status(400).json({ error: `Unsupported POS provider: ${provider}` });
          return;
        }
        throw err;
      }

      // Build a minimal config for the connection test
      const testConfig: StorePosConfig = {
        storeId: req.body.storeId || 'test',
        provider,
        enabled: true,
        credentials: req.body.credentials || {},
        menuMappings: [],
        settings: {
          autoAcceptOrders: false,
          syncMenuOnPush: false,
          retryPolicy: { maxAttempts: 1, backoffMs: [1000] },
        },
      };

      const status = await adapter.testConnection(testConfig);

      logger.info('POS connection test', {
        provider,
        connected: status.connected,
        latencyMs: status.latencyMs,
        testedBy: (req as AuthenticatedRequest).user?.email,
      });

      res.json(status);
    } catch (error) {
      const err = error as Error;
      logger.error('Error testing POS connection', {
        provider: req.params.provider,
        error: err.message,
      });
      res.status(500).json({ connected: false, latencyMs: 0, error: err.message });
    }
  }
);

/**
 * POST /api/v1/pos/sync-menu/:storeId
 * Generate menu mappings from Sanity CMS menu + Square catalog.
 * Requires sanityMenu and squareCatalog arrays in the request body.
 */
router.post('/sync-menu/:storeId', adminAuth, jsonParser, async (req: Request, res: Response) => {
  try {
    const storeId = req.params.storeId as string;
    const { sanityMenu, squareCatalog, save } = req.body;

    if (!Array.isArray(sanityMenu)) {
      res.status(400).json({ error: 'sanityMenu must be an array' });
      return;
    }

    if (!Array.isArray(squareCatalog)) {
      res.status(400).json({ error: 'squareCatalog must be an array' });
      return;
    }

    const result = generateMappings(storeId, sanityMenu, squareCatalog);

    // Optionally persist the mappings
    if (save === true && result.mapped.length > 0) {
      await saveMappings(storeId, result.mapped);
    }

    logger.info('Menu sync completed via admin API', {
      storeId,
      mapped: result.mapped.length,
      unmapped: result.unmapped.length,
      saved: save === true,
      syncedBy: (req as AuthenticatedRequest).user?.email,
    });

    res.json({
      storeId,
      mapped: result.mapped,
      unmapped: result.unmapped,
      saved: save === true,
    });
  } catch (error) {
    const err = error as Error;
    logger.error('Error syncing menu', { storeId: req.params.storeId, error: err.message });
    res.status(500).json({ error: 'Failed to sync menu' });
  }
});

export default router;
