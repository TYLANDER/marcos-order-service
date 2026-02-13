/**
 * Environment Variable Validation
 *
 * Validates critical environment variables at startup to fail fast
 * with clear error messages instead of cryptic runtime failures.
 */

import logger from './logger';

interface ValidationError {
  variable: string;
  message: string;
}

export function validateEnvironment(): void {
  const errors: ValidationError[] = [];
  const env = process.env.NODE_ENV || 'development';
  const isProduction = env === 'production' || env === 'staging';

  // STRIPE_SECRET_KEY - required always
  const stripeKey = process.env.STRIPE_SECRET_KEY;
  if (!stripeKey) {
    errors.push({
      variable: 'STRIPE_SECRET_KEY',
      message: 'Required for payment processing',
    });
  } else if (!stripeKey.startsWith('sk_test_') && !stripeKey.startsWith('sk_live_')) {
    errors.push({
      variable: 'STRIPE_SECRET_KEY',
      message: 'Must start with sk_test_ or sk_live_',
    });
  }

  // STRIPE_WEBHOOK_SECRET - required in staging/production
  if (isProduction && !process.env.STRIPE_WEBHOOK_SECRET) {
    errors.push({
      variable: 'STRIPE_WEBHOOK_SECRET',
      message: 'Required in staging/production for webhook signature verification',
    });
  }

  // JWT_SECRET - must not be default in staging/production
  if (isProduction && (!process.env.JWT_SECRET || process.env.JWT_SECRET === 'dev-secret')) {
    errors.push({
      variable: 'JWT_SECRET',
      message: 'Must be set to a secure value in staging/production (not "dev-secret")',
    });
  }

  // DATABASE_URL - required always
  if (!process.env.DATABASE_URL) {
    errors.push({
      variable: 'DATABASE_URL',
      message: 'Required for database connection',
    });
  }

  if (errors.length > 0) {
    for (const error of errors) {
      logger.error(`Environment validation failed: ${error.variable} - ${error.message}`);
    }
    throw new Error(
      `Missing or invalid environment variables:\n${errors.map((e) => `  - ${e.variable}: ${e.message}`).join('\n')}`
    );
  }

  logger.info('Environment validation passed', { environment: env });
}
