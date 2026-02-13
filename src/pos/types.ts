/**
 * Internal POS types for the order service.
 * Extends the shared types from @marcos-pizza/types with service-specific
 * error classes and utilities.
 */

import { PosProvider } from '../types/shared';

/**
 * Error thrown by POS adapters when a provider-specific operation fails.
 * Includes retry classification to drive the retry/dead-letter logic in posService.
 */
export class PosError extends Error {
  constructor(
    message: string,
    public readonly provider: PosProvider,
    public readonly isRetryable: boolean,
    public readonly statusCode?: number,
    public readonly originalError?: Error
  ) {
    super(message);
    this.name = 'PosError';
  }
}

/**
 * Error thrown when the adapter factory is asked for an unknown provider.
 */
export class PosProviderNotSupportedError extends Error {
  constructor(provider: string) {
    super(`POS provider '${provider}' is not supported`);
    this.name = 'PosProviderNotSupportedError';
  }
}

/**
 * Classify HTTP status codes as retryable (transient server errors).
 */
export function isRetryableError(statusCode: number): boolean {
  return [500, 502, 503, 504].includes(statusCode);
}

/**
 * Classify network error codes as retryable.
 */
export function isRetryableNetworkError(code: string): boolean {
  return ['ECONNREFUSED', 'ETIMEDOUT', 'ECONNRESET', 'EPIPE'].includes(code);
}
