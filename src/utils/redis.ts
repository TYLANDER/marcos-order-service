import { createClient, RedisClientType } from 'redis';
import logger from './logger';

let redisClient: RedisClientType | null = null;

export const connectRedis = async (): Promise<RedisClientType> => {
  const host = process.env.REDIS_HOST || 'localhost';
  const port = parseInt(process.env.REDIS_PORT || '6379', 10);
  const useTls = process.env.REDIS_TLS === 'true' || port === 6380;

  // Build socket config based on TLS requirement
  const socketConfig = useTls
    ? {
        host,
        port,
        tls: true as const,
        rejectUnauthorized: false, // Azure uses self-signed certs
      }
    : {
        host,
        port,
      };

  redisClient = createClient({
    socket: socketConfig,
    password: process.env.REDIS_PASSWORD,
  });

  redisClient.on('error', (err: Error) => {
    logger.error('Redis Client Error:', err);
  });

  redisClient.on('connect', () => {
    logger.info('Redis client connected');
  });

  await redisClient.connect();
  return redisClient;
};

export const getRedis = (): RedisClientType => {
  if (!redisClient) {
    throw new Error('Redis client not initialized');
  }
  return redisClient;
};
