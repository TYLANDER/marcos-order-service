/**
 * Marco's Pizza Order Service
 *
 * Main entry point for the order management microservice.
 * Handles order creation, status management, payments, and real-time updates.
 */

import 'dotenv/config';
import express, { Request, Response, NextFunction } from 'express';
import http from 'http';
import helmet from 'helmet';
import cors from 'cors';
import swaggerUi from 'swagger-ui-express';

// Import existing JavaScript modules (will be migrated incrementally)
import logger from './utils/logger';
import orderRoutes from './routes/orderRoutes';
import healthRoutes from './routes/healthRoutes';
import webhookRoutes from './routes/webhookRoutes';
import marketplaceWebhookRoutes from './routes/marketplaceWebhookRoutes';
import paymentRoutes from './routes/paymentRoutes';
import capacityRoutes from './routes/capacityRoutes';
import posRoutes from './routes/posRoutes';
import errorHandler from './middleware/errorHandler';
import { initializeDatabase } from './db/connection';
import { connectRedis } from './utils/redis';
import { initializeEventBus } from './events/eventBus';
import { initializeWebSocket, getStats as getWsStats } from './websocket/wsHandler';
import swaggerSpec from './openapi';
import { validateEnvironment } from './utils/envValidation';
import { initPosEventHandler } from './pos/posEventHandler';
import { initMarketplaceStatusSync } from './services/marketplaceStatusService';

// Types
import type { ServiceConfig } from './types';

// ============================================
// Configuration
// ============================================

const config: Partial<ServiceConfig> = {
  port: parseInt(process.env.PORT || '3000', 10),
  databaseUrl: process.env.DATABASE_URL || '',
  redisUrl: process.env.REDIS_URL,
  rabbitMqUrl: process.env.RABBITMQ_URL,
  stripeSecretKey: process.env.STRIPE_SECRET_KEY,
  jwtSecret: process.env.JWT_SECRET || 'dev-secret',
  environment: (process.env.NODE_ENV as ServiceConfig['environment']) || 'development',
};

// ============================================
// Express App Setup
// ============================================

const app = express();
const server = http.createServer(app);
const PORT = config.port;

// Security middleware
app.use(helmet());
const corsOrigin = (() => {
  const env = process.env.NODE_ENV || 'development';
  if (process.env.ALLOWED_ORIGINS) {
    return process.env.ALLOWED_ORIGINS.split(',').map((o) => o.trim());
  }
  if (env === 'development') {
    return true; // Allow all origins in development
  }
  // Staging/production defaults
  return [
    'https://marcos.app',
    'https://marcosordermanagement.com',
    'https://staging-api.marcos.app',
  ];
})();

app.use(
  cors({
    origin: corsOrigin,
    credentials: true,
  })
);

// Webhook routes MUST be registered before body parsing
// Stripe requires raw body for signature verification
app.use('/webhooks/stripe', express.raw({ type: 'application/json' }), webhookRoutes);

// Marketplace webhook routes — also need raw body for HMAC signature verification
app.use(
  '/webhooks/marketplace',
  express.raw({ type: 'application/json' }),
  marketplaceWebhookRoutes
);

// POS webhook routes - also need raw body for HMAC signature verification
app.use('/api/v1/pos', express.raw({ type: 'application/json' }), posRoutes);

// Body parsing for all other routes
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Request logging
app.use((req: Request, _res: Response, next: NextFunction) => {
  logger.info(`${req.method} ${req.path}`, {
    ip: req.ip,
    userAgent: req.get('user-agent'),
  });
  next();
});

// ============================================
// API Documentation
// ============================================

app.use(
  '/api-docs',
  swaggerUi.serve,
  swaggerUi.setup(swaggerSpec, {
    customCss: '.swagger-ui .topbar { display: none }',
    customSiteTitle: "Marco's Pizza Order Service API",
  })
);

app.get('/api-docs.json', (_req: Request, res: Response) => {
  res.setHeader('Content-Type', 'application/json');
  res.send(swaggerSpec);
});

// ============================================
// Routes
// ============================================

app.use('/health', healthRoutes);
app.use('/api/v1/orders', orderRoutes);
app.use('/api/orders', orderRoutes); // Alias for iOS app compatibility
app.use('/api/payments', paymentRoutes); // Payment processing routes
app.use('/api/v1/stores', capacityRoutes); // Capacity management routes

// Error handling
app.use(errorHandler);

// WebSocket stats endpoint
app.get('/ws/stats', (_req: Request, res: Response) => {
  res.json(getWsStats());
});

// ============================================
// Service Initialization
// ============================================

async function initialize(): Promise<void> {
  try {
    // Validate environment variables before anything else
    validateEnvironment();

    // Connect to PostgreSQL
    await initializeDatabase();
    logger.info('Connected to PostgreSQL');

    // Connect to Redis
    await connectRedis();
    logger.info('Connected to Redis');

    // Initialize event bus
    await initializeEventBus();
    logger.info('Event bus initialized');

    // Initialize POS event handler (subscribes to order.confirmed)
    await initPosEventHandler();

    // Initialize marketplace status sync (subscribes to order.status.changed)
    await initMarketplaceStatusSync();

    // Initialize WebSocket server
    initializeWebSocket(server);
    logger.info('WebSocket server initialized');

    // Start HTTP + WebSocket server
    server.listen(PORT, () => {
      logger.info(`Order Service listening on port ${PORT}`);
      logger.info(`WebSocket available at ws://localhost:${PORT}/ws`);
      logger.info(`Environment: ${config.environment}`);
      logger.info(`API Docs: http://localhost:${PORT}/api-docs`);
    });
  } catch (error) {
    logger.error('Failed to initialize service:', error);
    process.exit(1);
  }
}

// ============================================
// Graceful Shutdown
// ============================================

process.on('SIGTERM', () => {
  logger.info('SIGTERM received, shutting down gracefully');
  server.close(() => {
    logger.info('HTTP server closed');
    process.exit(0);
  });
});

process.on('SIGINT', () => {
  logger.info('SIGINT received, shutting down gracefully');
  server.close(() => {
    logger.info('HTTP server closed');
    process.exit(0);
  });
});

// Start the service
initialize();

export { app, server };
