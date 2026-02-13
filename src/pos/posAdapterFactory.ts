/**
 * POS Adapter Factory
 *
 * Registry-based factory that resolves POS adapters by provider name.
 * Adapters self-register via registerAdapter() at module load time.
 */

import { PosAdapter, PosProvider } from '../types/shared';
import { PosProviderNotSupportedError } from './types';

const adapters: Map<PosProvider, () => PosAdapter> = new Map();

/**
 * Register an adapter factory function for a given POS provider.
 * Called once per adapter at module load time.
 */
export function registerAdapter(provider: PosProvider, factory: () => PosAdapter): void {
  adapters.set(provider, factory);
}

/**
 * Resolve and instantiate a POS adapter for the given provider.
 * Throws PosProviderNotSupportedError if no adapter is registered.
 */
export function getAdapter(provider: PosProvider): PosAdapter {
  const factory = adapters.get(provider);
  if (!factory) {
    throw new PosProviderNotSupportedError(provider);
  }
  return factory();
}
