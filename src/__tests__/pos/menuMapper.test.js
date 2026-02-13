/**
 * Menu Mapper Tests
 *
 * Tests for Sanity SKU -> Square Catalog ID mapping logic.
 * Verifies:
 * - SKU maps to CatalogItemVariation ID (NOT CatalogItem)
 * - Topping codes map to CatalogModifier IDs
 * - mapOrderItems returns quantity as string
 * - Unmapped items are reported
 * - DB persistence (getMappings / saveMappings)
 */

jest.mock('../../db/connection', () => ({
  query: jest.fn(),
}));

jest.mock('../../utils/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
}));

const { query } = require('../../db/connection');
const {
  generateMappings,
  mapOrderItems,
  getMappings,
  saveMappings,
} = require('../../pos/menuMapper');

// ─────────────────────────────────────────────────────────────────
// Test fixtures
// ─────────────────────────────────────────────────────────────────

const sanityMenu = [
  {
    sku: 'PIZ-PEPP-LG',
    name: 'Pepperoni Pizza',
    variations: [{ name: 'Large', variationType: 'size' }],
    toppings: [
      { code: 'PEP', name: 'Pepperoni' },
      { code: 'MUSH', name: 'Mushrooms' },
    ],
  },
  {
    sku: 'SUB-ITAL',
    name: 'Italian Sub',
    variations: [{ name: 'Regular', variationType: 'size' }],
  },
  {
    sku: 'DRK-COKE',
    name: 'Coke',
  },
];

const squareCatalog = [
  {
    id: 'SQ_ITEM_PIZZA',
    type: 'ITEM',
    itemData: {
      name: 'Pepperoni Pizza',
      variations: [
        { id: 'SQ_VAR_SM', itemVariationData: { name: 'Small' } },
        { id: 'SQ_VAR_001', itemVariationData: { name: 'Large' } },
      ],
    },
  },
  {
    id: 'SQ_ITEM_SUB',
    type: 'ITEM',
    itemData: {
      name: 'Italian Sub',
      variations: [{ id: 'SQ_VAR_SUB', itemVariationData: { name: 'Regular' } }],
    },
  },
  {
    id: 'SQ_ITEM_COKE',
    type: 'ITEM',
    itemData: {
      name: 'Coke',
      variations: [{ id: 'SQ_VAR_COKE', itemVariationData: { name: 'Regular' } }],
    },
  },
  {
    id: 'SQ_MODLIST_TOPPINGS',
    type: 'MODIFIER_LIST',
    modifierListData: {
      name: 'Pizza Toppings',
      modifiers: [
        { id: 'SQ_MOD_PEP', modifierData: { name: 'Pepperoni' } },
        { id: 'SQ_MOD_MUSH', modifierData: { name: 'Mushrooms' } },
        { id: 'SQ_MOD_ONION', modifierData: { name: 'Onions' } },
      ],
    },
  },
];

// ─────────────────────────────────────────────────────────────────
// Tests
// ─────────────────────────────────────────────────────────────────

describe('Menu Mapper', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('generateMappings', () => {
    it('generates mappings linking SKU to CatalogItemVariation ID', () => {
      const result = generateMappings('store_1', sanityMenu, squareCatalog);

      const pizzaMapping = result.mapped.find((m) => m.marcosSku === 'PIZ-PEPP-LG');
      expect(pizzaMapping).toBeDefined();
      // CRITICAL: Must map to CatalogItemVariation ID, NOT CatalogItem ID
      expect(pizzaMapping.posItemId).toBe('SQ_VAR_001');
      expect(pizzaMapping.posItemId).not.toBe('SQ_ITEM_PIZZA');
    });

    it('maps topping codes to CatalogModifier IDs', () => {
      const result = generateMappings('store_1', sanityMenu, squareCatalog);

      const pizzaMapping = result.mapped.find((m) => m.marcosSku === 'PIZ-PEPP-LG');
      expect(pizzaMapping.posModifierIds).toEqual({
        PEP: 'SQ_MOD_PEP',
        MUSH: 'SQ_MOD_MUSH',
      });
    });

    it('maps items without variations to single variation', () => {
      const result = generateMappings('store_1', sanityMenu, squareCatalog);

      const cokeMapping = result.mapped.find((m) => m.marcosSku === 'DRK-COKE');
      expect(cokeMapping).toBeDefined();
      expect(cokeMapping.posItemId).toBe('SQ_VAR_COKE');
    });

    it('maps all provided menu items', () => {
      const result = generateMappings('store_1', sanityMenu, squareCatalog);

      expect(result.mapped).toHaveLength(3);
      expect(result.unmapped).toHaveLength(0);

      const skus = result.mapped.map((m) => m.marcosSku);
      expect(skus).toContain('PIZ-PEPP-LG');
      expect(skus).toContain('SUB-ITAL');
      expect(skus).toContain('DRK-COKE');
    });

    it('reports unmapped items when no Square match exists', () => {
      const unmatchedMenu = [
        {
          sku: 'PIZ-BBQ-SM',
          name: 'BBQ Chicken Pizza',
          variations: [{ name: 'Small', variationType: 'size' }],
        },
      ];

      const result = generateMappings('store_1', unmatchedMenu, squareCatalog);

      expect(result.mapped).toHaveLength(0);
      expect(result.unmapped).toContain('PIZ-BBQ-SM');
    });

    it('handles case-insensitive name matching', () => {
      const mixedCaseMenu = [{ sku: 'DRK-COKE', name: 'coke' }];

      const result = generateMappings('store_1', mixedCaseMenu, squareCatalog);

      expect(result.mapped).toHaveLength(1);
      expect(result.mapped[0].posItemId).toBe('SQ_VAR_COKE');
    });

    it('handles empty menus gracefully', () => {
      const result = generateMappings('store_1', [], squareCatalog);
      expect(result.mapped).toHaveLength(0);
      expect(result.unmapped).toHaveLength(0);
    });

    it('handles empty Square catalog', () => {
      const result = generateMappings('store_1', sanityMenu, []);
      expect(result.mapped).toHaveLength(0);
      expect(result.unmapped).toHaveLength(3);
    });

    it('handles standalone MODIFIER type entries in catalog', () => {
      const catalogWithStandaloneModifiers = [
        ...squareCatalog.filter((i) => i.type !== 'MODIFIER_LIST'),
        {
          id: 'SQ_MOD_PEP',
          type: 'MODIFIER',
          modifierData: { name: 'Pepperoni', modifierListId: 'SQ_MODLIST_TOPPINGS' },
        },
        {
          id: 'SQ_MOD_MUSH',
          type: 'MODIFIER',
          modifierData: { name: 'Mushrooms', modifierListId: 'SQ_MODLIST_TOPPINGS' },
        },
      ];

      const pizzaOnly = [sanityMenu[0]];
      const result = generateMappings('store_1', pizzaOnly, catalogWithStandaloneModifiers);

      const pizzaMapping = result.mapped.find((m) => m.marcosSku === 'PIZ-PEPP-LG');
      expect(pizzaMapping).toBeDefined();
      expect(pizzaMapping.posModifierIds).toEqual({
        PEP: 'SQ_MOD_PEP',
        MUSH: 'SQ_MOD_MUSH',
      });
    });
  });

  describe('mapOrderItems', () => {
    beforeEach(() => {
      // Mock getMappings via DB query
      query.mockResolvedValue({
        rows: [
          {
            marcos_sku: 'PIZ-PEPP-LG',
            pos_item_id: 'SQ_VAR_001',
            pos_modifier_group_ids: null,
            pos_modifier_ids: { PEP: 'SQ_MOD_PEP', MUSH: 'SQ_MOD_MUSH' },
          },
          {
            marcos_sku: 'SUB-ITAL',
            pos_item_id: 'SQ_VAR_SUB',
            pos_modifier_group_ids: null,
            pos_modifier_ids: null,
          },
          {
            marcos_sku: 'DRK-COKE',
            pos_item_id: 'SQ_VAR_COKE',
            pos_modifier_group_ids: null,
            pos_modifier_ids: null,
          },
        ],
      });
    });

    it('returns Square-formatted line items with string quantity', async () => {
      const orderItems = [
        { sku: 'PIZ-PEPP-LG', quantity: 1, toppings: [{ code: 'PEP' }, { code: 'MUSH' }] },
        { sku: 'SUB-ITAL', quantity: 1 },
        { sku: 'DRK-COKE', quantity: 2 },
      ];

      const result = await mapOrderItems(orderItems, 'store_1');

      expect(result.lineItems).toHaveLength(3);
      expect(result.unmappedSkus).toHaveLength(0);

      // Verify quantity is a string (Square API requirement)
      for (const item of result.lineItems) {
        expect(typeof item.quantity).toBe('string');
      }
    });

    it('maps pizza with correct catalog_object_id and modifiers', async () => {
      const orderItems = [
        { sku: 'PIZ-PEPP-LG', quantity: 1, toppings: [{ code: 'PEP' }, { code: 'MUSH' }] },
      ];

      const result = await mapOrderItems(orderItems, 'store_1');

      expect(result.lineItems[0]).toEqual({
        catalog_object_id: 'SQ_VAR_001',
        quantity: '1',
        modifiers: [{ catalog_object_id: 'SQ_MOD_PEP' }, { catalog_object_id: 'SQ_MOD_MUSH' }],
      });
    });

    it('maps items without toppings (no modifiers field)', async () => {
      const orderItems = [{ sku: 'SUB-ITAL', quantity: 1 }];

      const result = await mapOrderItems(orderItems, 'store_1');

      expect(result.lineItems[0]).toEqual({
        catalog_object_id: 'SQ_VAR_SUB',
        quantity: '1',
      });
      expect(result.lineItems[0].modifiers).toBeUndefined();
    });

    it('reports unmapped SKUs', async () => {
      const orderItems = [
        { sku: 'PIZ-PEPP-LG', quantity: 1 },
        { sku: 'UNKNOWN-SKU', quantity: 1 },
      ];

      const result = await mapOrderItems(orderItems, 'store_1');

      expect(result.lineItems).toHaveLength(1);
      expect(result.unmappedSkus).toContain('UNKNOWN-SKU');
    });

    it('handles quantity as string (Square requires string)', async () => {
      const orderItems = [{ sku: 'DRK-COKE', quantity: 5 }];

      const result = await mapOrderItems(orderItems, 'store_1');

      expect(result.lineItems[0].quantity).toBe('5');
    });
  });

  describe('getMappings', () => {
    it('retrieves mappings from database for a store', async () => {
      query.mockResolvedValue({
        rows: [
          {
            marcos_sku: 'PIZ-PEPP-LG',
            pos_item_id: 'SQ_VAR_001',
            pos_modifier_group_ids: null,
            pos_modifier_ids: { PEP: 'SQ_MOD_PEP' },
          },
        ],
      });

      const mappings = await getMappings('store_1');

      expect(query).toHaveBeenCalledWith(expect.stringContaining('pos_menu_mappings'), ['store_1']);
      expect(mappings).toHaveLength(1);
      expect(mappings[0]).toEqual({
        marcosSku: 'PIZ-PEPP-LG',
        posItemId: 'SQ_VAR_001',
        posModifierIds: { PEP: 'SQ_MOD_PEP' },
      });
    });

    it('returns empty array when no mappings exist', async () => {
      query.mockResolvedValue({ rows: [] });

      const mappings = await getMappings('store_no_mappings');

      expect(mappings).toEqual([]);
    });

    it('omits null modifier fields from result', async () => {
      query.mockResolvedValue({
        rows: [
          {
            marcos_sku: 'DRK-COKE',
            pos_item_id: 'SQ_VAR_COKE',
            pos_modifier_group_ids: null,
            pos_modifier_ids: null,
          },
        ],
      });

      const mappings = await getMappings('store_1');

      expect(mappings[0]).toEqual({
        marcosSku: 'DRK-COKE',
        posItemId: 'SQ_VAR_COKE',
      });
      expect(mappings[0].posModifierGroupIds).toBeUndefined();
      expect(mappings[0].posModifierIds).toBeUndefined();
    });
  });

  describe('saveMappings', () => {
    it('upserts mappings to database', async () => {
      query.mockResolvedValue({ rows: [] });

      const mappings = [
        {
          marcosSku: 'PIZ-PEPP-LG',
          posItemId: 'SQ_VAR_001',
          posModifierIds: { PEP: 'SQ_MOD_PEP' },
        },
        {
          marcosSku: 'DRK-COKE',
          posItemId: 'SQ_VAR_COKE',
        },
      ];

      await saveMappings('store_1', mappings);

      expect(query).toHaveBeenCalledTimes(2);

      // Verify first call (pizza with modifiers)
      expect(query).toHaveBeenCalledWith(expect.stringContaining('ON CONFLICT'), [
        'store_1',
        'PIZ-PEPP-LG',
        'SQ_VAR_001',
        null,
        JSON.stringify({ PEP: 'SQ_MOD_PEP' }),
      ]);

      // Verify second call (coke without modifiers)
      expect(query).toHaveBeenCalledWith(expect.stringContaining('ON CONFLICT'), [
        'store_1',
        'DRK-COKE',
        'SQ_VAR_COKE',
        null,
        null,
      ]);
    });

    it('handles empty mappings array', async () => {
      await saveMappings('store_1', []);

      expect(query).not.toHaveBeenCalled();
    });
  });
});
