/**
 * Marketplace Adapter Registry
 *
 * Central registry for all marketplace order adapters.
 * Each adapter handles signature verification and order normalization
 * for a specific third-party marketplace (DoorDash, UberEats, Grubhub, Google).
 */

import type { MarketplaceProvider, MarketplaceOrderAdapter } from '../../types/shared';
import { doordashAdapter } from './doordashAdapter';
import { ubereatsAdapter } from './ubereatsAdapter';
import { grubhubAdapter } from './grubhubAdapter';
import { googleAdapter } from './googleAdapter';

const adapters = new Map<MarketplaceProvider, MarketplaceOrderAdapter>();

adapters.set('doordash', doordashAdapter);
adapters.set('ubereats', ubereatsAdapter);
adapters.set('grubhub', grubhubAdapter);
adapters.set('google', googleAdapter);

/**
 * Get the adapter for a given marketplace provider.
 * Returns undefined if the provider is unknown.
 */
export function getMarketplaceAdapter(provider: string): MarketplaceOrderAdapter | undefined {
  return adapters.get(provider as MarketplaceProvider);
}

/**
 * Get the webhook secret for a given marketplace provider from environment variables.
 */
export function getWebhookSecret(provider: MarketplaceProvider): string | undefined {
  const secretMap: Record<MarketplaceProvider, string | undefined> = {
    doordash: process.env.DOORDASH_WEBHOOK_SECRET,
    ubereats: process.env.UBEREATS_WEBHOOK_SECRET,
    grubhub: process.env.GRUBHUB_WEBHOOK_SECRET,
    google: process.env.GOOGLE_WEBHOOK_SECRET,
  };
  return secretMap[provider];
}

/**
 * List of all supported marketplace providers.
 */
export const SUPPORTED_PROVIDERS: MarketplaceProvider[] = [
  'doordash',
  'ubereats',
  'grubhub',
  'google',
];
