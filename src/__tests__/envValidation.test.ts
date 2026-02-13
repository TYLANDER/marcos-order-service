/**
 * Environment Validation Tests
 *
 * Tests for validateEnvironment() which checks critical env vars at startup.
 */

jest.mock('../utils/logger', () => ({
  default: { info: jest.fn(), error: jest.fn(), warn: jest.fn() },
  __esModule: true,
}));

import { validateEnvironment } from '../utils/envValidation';
import logger from '../utils/logger';

const mockedLogger = logger as jest.Mocked<typeof logger>;

describe('validateEnvironment', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = { ...originalEnv };
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  /**
   * Helper to set the minimum valid env vars so validation passes.
   */
  function setValidEnv(overrides: Record<string, string | undefined> = {}) {
    process.env.STRIPE_SECRET_KEY = 'sk_test_abc123';
    process.env.DATABASE_URL = 'postgresql://localhost:5432/test';
    process.env.NODE_ENV = 'development';
    Object.assign(process.env, overrides);
  }

  // ── STRIPE_SECRET_KEY ──────────────────────────────────────────

  describe('STRIPE_SECRET_KEY', () => {
    it('should fail when STRIPE_SECRET_KEY is missing', () => {
      setValidEnv();
      delete process.env.STRIPE_SECRET_KEY;

      expect(() => validateEnvironment()).toThrow('STRIPE_SECRET_KEY');
      expect(mockedLogger.error).toHaveBeenCalledWith(expect.stringContaining('STRIPE_SECRET_KEY'));
    });

    it('should fail when STRIPE_SECRET_KEY has invalid prefix', () => {
      setValidEnv({ STRIPE_SECRET_KEY: 'pk_test_wrong_prefix' });

      expect(() => validateEnvironment()).toThrow('Must start with sk_test_ or sk_live_');
    });

    it('should accept sk_test_ prefix', () => {
      setValidEnv({ STRIPE_SECRET_KEY: 'sk_test_valid' });

      expect(() => validateEnvironment()).not.toThrow();
    });

    it('should accept sk_live_ prefix', () => {
      setValidEnv({ STRIPE_SECRET_KEY: 'sk_live_valid' });

      expect(() => validateEnvironment()).not.toThrow();
    });
  });

  // ── STRIPE_WEBHOOK_SECRET ──────────────────────────────────────

  describe('STRIPE_WEBHOOK_SECRET', () => {
    it('should fail in production when STRIPE_WEBHOOK_SECRET is missing', () => {
      setValidEnv({ NODE_ENV: 'production', JWT_SECRET: 'secure-value' });
      delete process.env.STRIPE_WEBHOOK_SECRET;

      expect(() => validateEnvironment()).toThrow('STRIPE_WEBHOOK_SECRET');
    });

    it('should fail in staging when STRIPE_WEBHOOK_SECRET is missing', () => {
      setValidEnv({ NODE_ENV: 'staging', JWT_SECRET: 'secure-value' });
      delete process.env.STRIPE_WEBHOOK_SECRET;

      expect(() => validateEnvironment()).toThrow('STRIPE_WEBHOOK_SECRET');
    });

    it('should not require STRIPE_WEBHOOK_SECRET in development', () => {
      setValidEnv({ NODE_ENV: 'development' });
      delete process.env.STRIPE_WEBHOOK_SECRET;

      expect(() => validateEnvironment()).not.toThrow();
    });

    it('should pass in production when STRIPE_WEBHOOK_SECRET is set', () => {
      setValidEnv({
        NODE_ENV: 'production',
        JWT_SECRET: 'secure-value',
        STRIPE_WEBHOOK_SECRET: 'whsec_test',
      });

      expect(() => validateEnvironment()).not.toThrow();
    });
  });

  // ── JWT_SECRET ─────────────────────────────────────────────────

  describe('JWT_SECRET', () => {
    it('should fail in production when JWT_SECRET is missing', () => {
      setValidEnv({
        NODE_ENV: 'production',
        STRIPE_WEBHOOK_SECRET: 'whsec_test',
      });
      delete process.env.JWT_SECRET;

      expect(() => validateEnvironment()).toThrow('JWT_SECRET');
    });

    it('should fail in production when JWT_SECRET is "dev-secret"', () => {
      setValidEnv({
        NODE_ENV: 'production',
        STRIPE_WEBHOOK_SECRET: 'whsec_test',
        JWT_SECRET: 'dev-secret',
      });

      expect(() => validateEnvironment()).toThrow('JWT_SECRET');
      expect(mockedLogger.error).toHaveBeenCalledWith(expect.stringContaining('not "dev-secret"'));
    });

    it('should fail in staging when JWT_SECRET is "dev-secret"', () => {
      setValidEnv({
        NODE_ENV: 'staging',
        STRIPE_WEBHOOK_SECRET: 'whsec_test',
        JWT_SECRET: 'dev-secret',
      });

      expect(() => validateEnvironment()).toThrow('JWT_SECRET');
    });

    it('should allow "dev-secret" in development', () => {
      setValidEnv({ NODE_ENV: 'development', JWT_SECRET: 'dev-secret' });

      expect(() => validateEnvironment()).not.toThrow();
    });

    it('should pass in production with a secure JWT_SECRET', () => {
      setValidEnv({
        NODE_ENV: 'production',
        JWT_SECRET: 'a-very-secure-secret',
        STRIPE_WEBHOOK_SECRET: 'whsec_test',
      });

      expect(() => validateEnvironment()).not.toThrow();
    });
  });

  // ── DATABASE_URL ───────────────────────────────────────────────

  describe('DATABASE_URL', () => {
    it('should fail when DATABASE_URL is missing', () => {
      setValidEnv();
      delete process.env.DATABASE_URL;

      expect(() => validateEnvironment()).toThrow('DATABASE_URL');
    });

    it('should pass when DATABASE_URL is set', () => {
      setValidEnv({ DATABASE_URL: 'postgresql://localhost/db' });

      expect(() => validateEnvironment()).not.toThrow();
    });
  });

  // ── Error aggregation ─────────────────────────────────────────

  describe('error aggregation', () => {
    it('should aggregate multiple errors into a single throw', () => {
      process.env.NODE_ENV = 'production';
      delete process.env.STRIPE_SECRET_KEY;
      delete process.env.DATABASE_URL;
      delete process.env.STRIPE_WEBHOOK_SECRET;
      delete process.env.JWT_SECRET;

      expect(() => validateEnvironment()).toThrow(/Missing or invalid environment variables/);

      try {
        validateEnvironment();
      } catch (e: unknown) {
        const msg = (e as Error).message;
        expect(msg).toContain('STRIPE_SECRET_KEY');
        expect(msg).toContain('DATABASE_URL');
        expect(msg).toContain('STRIPE_WEBHOOK_SECRET');
        expect(msg).toContain('JWT_SECRET');
      }
    });

    it('should log each error individually via logger.error', () => {
      process.env.NODE_ENV = 'production';
      delete process.env.STRIPE_SECRET_KEY;
      delete process.env.DATABASE_URL;
      delete process.env.STRIPE_WEBHOOK_SECRET;
      delete process.env.JWT_SECRET;

      expect(() => validateEnvironment()).toThrow();

      // 4 errors: STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, JWT_SECRET, DATABASE_URL
      expect(mockedLogger.error).toHaveBeenCalledTimes(4);
      expect(mockedLogger.error).toHaveBeenCalledWith(expect.stringContaining('STRIPE_SECRET_KEY'));
      expect(mockedLogger.error).toHaveBeenCalledWith(expect.stringContaining('DATABASE_URL'));
    });
  });

  // ── Success path ───────────────────────────────────────────────

  describe('success path', () => {
    it('should not throw when all required vars are set in development', () => {
      setValidEnv();

      expect(() => validateEnvironment()).not.toThrow();
    });

    it('should not throw when all required vars are set in production', () => {
      setValidEnv({
        NODE_ENV: 'production',
        JWT_SECRET: 'secure-production-secret',
        STRIPE_WEBHOOK_SECRET: 'whsec_prod',
      });

      expect(() => validateEnvironment()).not.toThrow();
    });

    it('should log success via logger.info', () => {
      setValidEnv();

      validateEnvironment();

      expect(mockedLogger.info).toHaveBeenCalledWith('Environment validation passed', {
        environment: 'development',
      });
    });

    it('should log success with correct environment name', () => {
      setValidEnv({
        NODE_ENV: 'production',
        JWT_SECRET: 'secure-secret',
        STRIPE_WEBHOOK_SECRET: 'whsec_test',
      });

      validateEnvironment();

      expect(mockedLogger.info).toHaveBeenCalledWith('Environment validation passed', {
        environment: 'production',
      });
    });

    it('should default NODE_ENV to development when unset', () => {
      setValidEnv();
      delete process.env.NODE_ENV;

      validateEnvironment();

      expect(mockedLogger.info).toHaveBeenCalledWith('Environment validation passed', {
        environment: 'development',
      });
    });
  });
});
