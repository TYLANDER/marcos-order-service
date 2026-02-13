import { Router, Request, Response } from 'express';
import { getPool } from '../db/connection';
import { getRedis } from '../utils/redis';
import logger from '../utils/logger';

const router = Router();

interface HealthCheck {
  database: boolean;
  redis: boolean;
  overall: boolean;
}

interface DependencyStatus {
  status: 'healthy' | 'unhealthy';
  responseTime?: number;
  error?: string;
}

interface DetailedHealth {
  status: 'healthy' | 'degraded';
  timestamp: string;
  service: string;
  version: string;
  uptime: number;
  memory: NodeJS.MemoryUsage;
  dependencies: {
    database?: DependencyStatus;
    redis?: DependencyStatus;
  };
}

// Liveness probe - basic health check
router.get('/live', (_req: Request, res: Response) => {
  res.status(200).json({ status: 'alive' });
});

// Readiness probe - check dependencies
router.get('/ready', async (_req: Request, res: Response) => {
  const checks: HealthCheck = {
    database: false,
    redis: false,
    overall: false,
  };

  try {
    // Check database
    const pool = getPool();
    const dbResult = await pool.query('SELECT 1');
    checks.database = dbResult.rows.length === 1;
  } catch (error) {
    logger.error('Database health check failed:', error);
  }

  try {
    // Check Redis
    const redis = getRedis();
    await redis.ping();
    checks.redis = true;
  } catch (error) {
    logger.error('Redis health check failed:', error);
  }

  checks.overall = checks.database && checks.redis;

  const status = checks.overall ? 200 : 503;
  res.status(status).json(checks);
});

// Detailed health check
router.get('/', async (_req: Request, res: Response) => {
  const health: DetailedHealth = {
    status: 'healthy',
    timestamp: new Date().toISOString(),
    service: 'order-service',
    version: process.env.npm_package_version || '1.0.0',
    uptime: process.uptime(),
    memory: process.memoryUsage(),
    dependencies: {},
  };

  try {
    // Check database
    const pool = getPool();
    const start = Date.now();
    await pool.query('SELECT 1');
    health.dependencies.database = {
      status: 'healthy',
      responseTime: Date.now() - start,
    };
  } catch (error) {
    const err = error as Error;
    health.dependencies.database = {
      status: 'unhealthy',
      error: err.message,
    };
    health.status = 'degraded';
  }

  try {
    // Check Redis
    const redis = getRedis();
    const start = Date.now();
    await redis.ping();
    health.dependencies.redis = {
      status: 'healthy',
      responseTime: Date.now() - start,
    };
  } catch (error) {
    const err = error as Error;
    health.dependencies.redis = {
      status: 'unhealthy',
      error: err.message,
    };
    health.status = 'degraded';
  }

  const statusCode = health.status === 'healthy' ? 200 : 503;
  res.status(statusCode).json(health);
});

export default router;
