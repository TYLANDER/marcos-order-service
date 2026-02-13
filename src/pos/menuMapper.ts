/**
 * Menu Mapper - Sanity SKU to Square Catalog ID
 *
 * Translates Sanity CMS menu item SKUs and topping codes to Square Catalog
 * Object IDs. Supports auto-matching by name similarity and persists mappings
 * to the ordering.pos_menu_mappings table.
 */

import { PosMenuMapping } from '../types/shared';
import { query } from '../db/connection';
import logger from '../utils/logger';

// ─────────────────────────────────────────────────────────────────
// Types for menu data sources
// ─────────────────────────────────────────────────────────────────

export interface SanityMenuItem {
  sku: string;
  name: string;
  variations?: Array<{ name: string; variationType: string }>;
  toppings?: Array<{ code: string; name: string }>;
}

export interface SquareCatalogItem {
  id: string;
  type: string;
  itemData?: {
    name: string;
    variations?: Array<{
      id: string;
      itemVariationData: { name: string };
    }>;
  };
  itemVariationData?: { name: string; itemId: string };
  modifierData?: { name: string; modifierListId: string };
  modifierListData?: {
    name: string;
    modifiers?: Array<{
      id: string;
      modifierData: { name: string };
    }>;
  };
}

interface SquareLineItem {
  catalog_object_id: string;
  quantity: string;
  modifiers?: Array<{ catalog_object_id: string }>;
}

interface MappingResult {
  mapped: PosMenuMapping[];
  unmapped: string[];
}

// ─────────────────────────────────────────────────────────────────
// Name similarity matching
// ─────────────────────────────────────────────────────────────────

/**
 * Normalize a name for comparison: lowercase, trim, collapse whitespace.
 */
function normalizeName(name: string): string {
  return name.toLowerCase().trim().replace(/\s+/g, ' ');
}

/**
 * Check if two names match by case-insensitive comparison.
 * Also handles partial matching (e.g., "Pepperoni Pizza" contains "Pepperoni").
 */
function namesMatch(sanityName: string, squareName: string): boolean {
  const a = normalizeName(sanityName);
  const b = normalizeName(squareName);
  return a === b || b.includes(a) || a.includes(b);
}

// ─────────────────────────────────────────────────────────────────
// Core mapping functions
// ─────────────────────────────────────────────────────────────────

/**
 * Generate mappings between Sanity menu items and Square catalog items.
 *
 * Matches items by name similarity (case-insensitive) and maps:
 * - Sanity SKU -> Square CatalogItemVariation ID (NOT CatalogItem ID)
 * - Sanity topping codes -> Square CatalogModifier IDs
 */
export function generateMappings(
  storeId: string,
  sanityMenu: SanityMenuItem[],
  squareCatalog: SquareCatalogItem[]
): MappingResult {
  const mappings: PosMenuMapping[] = [];
  const unmapped: string[] = [];

  // Index Square items by type for efficient lookup
  const squareItems = squareCatalog.filter((item) => item.type === 'ITEM');
  const squareModifierLists = squareCatalog.filter((item) => item.type === 'MODIFIER_LIST');

  // Build a flat map of all modifiers across all modifier lists
  const allModifiers: Array<{ id: string; name: string }> = [];
  for (const modList of squareModifierLists) {
    if (modList.modifierListData?.modifiers) {
      for (const mod of modList.modifierListData.modifiers) {
        allModifiers.push({ id: mod.id, name: mod.modifierData.name });
      }
    }
  }

  // Also include standalone MODIFIER type entries from the catalog
  const standaloneModifiers = squareCatalog.filter((item) => item.type === 'MODIFIER');
  for (const mod of standaloneModifiers) {
    if (mod.modifierData) {
      allModifiers.push({ id: mod.id, name: mod.modifierData.name });
    }
  }

  for (const sanityItem of sanityMenu) {
    let matched = false;

    for (const sqItem of squareItems) {
      if (!sqItem.itemData) continue;

      // Check if the Square item name matches the Sanity item name
      if (!namesMatch(sanityItem.name, sqItem.itemData.name)) continue;

      // Find the matching variation
      const variations = sqItem.itemData.variations || [];
      let variationId: string | null = null;

      if (sanityItem.variations && sanityItem.variations.length > 0) {
        // Match by variation name
        for (const sanityVar of sanityItem.variations) {
          const matchingVar = variations.find((v) =>
            namesMatch(sanityVar.name, v.itemVariationData.name)
          );
          if (matchingVar) {
            variationId = matchingVar.id;
            break;
          }
        }
      } else if (variations.length === 1) {
        // Single variation: use it directly
        variationId = variations[0].id;
      } else if (variations.length > 0) {
        // Multiple variations but no Sanity variation info: use first as default
        variationId = variations[0].id;
      }

      if (!variationId) continue;

      // Map topping codes to modifier IDs
      const posModifierIds: Record<string, string> = {};
      if (sanityItem.toppings) {
        for (const topping of sanityItem.toppings) {
          const matchingMod = allModifiers.find((mod) => namesMatch(topping.name, mod.name));
          if (matchingMod) {
            posModifierIds[topping.code] = matchingMod.id;
          }
        }
      }

      const mapping: PosMenuMapping = {
        marcosSku: sanityItem.sku,
        posItemId: variationId,
        ...(Object.keys(posModifierIds).length > 0 && { posModifierIds }),
      };

      mappings.push(mapping);
      matched = true;
      break;
    }

    if (!matched) {
      unmapped.push(sanityItem.sku);
    }
  }

  logger.info('Menu mappings generated', {
    storeId,
    mapped: mappings.length,
    unmapped: unmapped.length,
    unmappedSkus: unmapped,
  });

  return { mapped: mappings, unmapped };
}

/**
 * Transform order items into Square-formatted line items using stored mappings.
 *
 * @param orderItems - Order items with SKU and topping info
 * @param storeId - Store to look up mappings for
 * @returns Square-formatted line items with catalog_object_id and string quantity
 */
export async function mapOrderItems(
  orderItems: Array<{
    sku: string;
    quantity: number;
    toppings?: Array<{ code: string }>;
  }>,
  storeId: string
): Promise<{ lineItems: SquareLineItem[]; unmappedSkus: string[] }> {
  const mappings = await getMappings(storeId);
  const lineItems: SquareLineItem[] = [];
  const unmappedSkus: string[] = [];

  // Index mappings by SKU for fast lookup
  const mappingBySku = new Map<string, PosMenuMapping>();
  for (const m of mappings) {
    mappingBySku.set(m.marcosSku, m);
  }

  for (const item of orderItems) {
    const mapping = mappingBySku.get(item.sku);
    if (!mapping) {
      unmappedSkus.push(item.sku);
      continue;
    }

    const lineItem: SquareLineItem = {
      catalog_object_id: mapping.posItemId,
      quantity: String(item.quantity),
    };

    // Map toppings to modifiers
    if (item.toppings && mapping.posModifierIds) {
      const modifiers: Array<{ catalog_object_id: string }> = [];
      for (const topping of item.toppings) {
        const modId = mapping.posModifierIds[topping.code];
        if (modId) {
          modifiers.push({ catalog_object_id: modId });
        }
      }
      if (modifiers.length > 0) {
        lineItem.modifiers = modifiers;
      }
    }

    lineItems.push(lineItem);
  }

  if (unmappedSkus.length > 0) {
    logger.warn('Unmapped SKUs during order mapping', { storeId, unmappedSkus });
  }

  return { lineItems, unmappedSkus };
}

/**
 * Retrieve stored menu mappings for a store from the database.
 */
export async function getMappings(storeId: string): Promise<PosMenuMapping[]> {
  const result = await query<{
    marcos_sku: string;
    pos_item_id: string;
    pos_modifier_group_ids: Record<string, string> | null;
    pos_modifier_ids: Record<string, string> | null;
  }>(
    `SELECT marcos_sku, pos_item_id, pos_modifier_group_ids, pos_modifier_ids
     FROM ordering.pos_menu_mappings
     WHERE store_id = $1`,
    [storeId]
  );

  return result.rows.map((row) => ({
    marcosSku: row.marcos_sku,
    posItemId: row.pos_item_id,
    ...(row.pos_modifier_group_ids && { posModifierGroupIds: row.pos_modifier_group_ids }),
    ...(row.pos_modifier_ids && { posModifierIds: row.pos_modifier_ids }),
  }));
}

/**
 * Save (upsert) menu mappings for a store to the database.
 */
export async function saveMappings(storeId: string, mappings: PosMenuMapping[]): Promise<void> {
  for (const mapping of mappings) {
    await query(
      `INSERT INTO ordering.pos_menu_mappings (store_id, marcos_sku, pos_item_id, pos_modifier_group_ids, pos_modifier_ids, updated_at)
       VALUES ($1, $2, $3, $4, $5, NOW())
       ON CONFLICT (store_id, marcos_sku)
       DO UPDATE SET pos_item_id = $3, pos_modifier_group_ids = $4, pos_modifier_ids = $5, updated_at = NOW()`,
      [
        storeId,
        mapping.marcosSku,
        mapping.posItemId,
        mapping.posModifierGroupIds ? JSON.stringify(mapping.posModifierGroupIds) : null,
        mapping.posModifierIds ? JSON.stringify(mapping.posModifierIds) : null,
      ]
    );
  }

  logger.info('Menu mappings saved', { storeId, count: mappings.length });
}
