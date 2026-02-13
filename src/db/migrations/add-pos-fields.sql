-- POS Integration Migration
-- Adds POS-related columns to orders table and creates POS configuration tables.
-- All new columns on existing tables are nullable to avoid breaking changes.

-- 1. Add POS columns to ordering.orders
ALTER TABLE ordering.orders ADD COLUMN pos_order_id VARCHAR(255) NULL;
ALTER TABLE ordering.orders ADD COLUMN pos_provider VARCHAR(50) NULL;
ALTER TABLE ordering.orders ADD COLUMN pos_pushed_at TIMESTAMPTZ NULL;
ALTER TABLE ordering.orders ADD COLUMN pos_status VARCHAR(50) NULL;

-- 2. Per-store POS configuration
CREATE TABLE ordering.store_pos_config (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id VARCHAR(255) NOT NULL UNIQUE,
    provider VARCHAR(50) NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT false,
    credentials JSONB NOT NULL DEFAULT '{}',
    settings JSONB NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Menu mapping: Sanity CMS SKU -> POS item/modifier IDs
CREATE TABLE ordering.pos_menu_mappings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id VARCHAR(255) NOT NULL,
    marcos_sku VARCHAR(100) NOT NULL,
    pos_item_id VARCHAR(255) NOT NULL,
    pos_modifier_group_ids JSONB DEFAULT '{}',
    pos_modifier_ids JSONB DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(store_id, marcos_sku)
);

-- 4. Indexes for efficient lookups
CREATE INDEX idx_store_pos_config_store_id ON ordering.store_pos_config(store_id);
CREATE INDEX idx_pos_menu_mappings_store_sku ON ordering.pos_menu_mappings(store_id, marcos_sku);
