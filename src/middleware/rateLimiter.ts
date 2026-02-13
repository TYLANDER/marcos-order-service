import rateLimit, { Options, RateLimitRequestHandler } from 'express-rate-limit';
import { Request, Response } from 'express';
import logger from '../utils/logger';

interface RateLimiterOptions {
  windowMs?: number;
  max?: number;
  message?: string;
  skipSuccessfulRequests?: boolean;
}

export const rateLimiter = (options: RateLimiterOptions = {}): RateLimitRequestHandler => {
  const {
    windowMs = 15 * 60 * 1000, // 15 minutes
    max = 500, // Increased: limit each IP to 500 requests per windowMs (was 100)
    message = 'Too many requests from this IP, please try again later.',
    skipSuccessfulRequests = false,
  } = options;

  const limiterOptions: Partial<Options> = {
    windowMs,
    max,
    message: {
      success: false,
      message,
    },
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests,
    handler: (req: Request, res: Response) => {
      logger.warn('Rate limit exceeded', {
        ip: req.ip,
        path: req.path,
        method: req.method,
      });
      res.status(429).json({
        success: false,
        message,
      });
    },
  };

  return rateLimit(limiterOptions);
};

// Specific rate limiters
export const authLimiter = rateLimiter({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 5, // 5 attempts per window
  message: 'Too many authentication attempts',
});

export const orderCreateLimiter = rateLimiter({
  windowMs: 60 * 1000, // 1 minute
  max: 100, // Increased temporarily - 100 orders per minute per IP
  message: 'Order creation rate limit exceeded',
});
