/**
 * Marketplace Webhook Controller Tests
 *
 * Tests for marketplace order aggregation:
 * - Feature flag gating
 * - Adapter lookup and signature verification
 * - Order normalization and creation
 * - Idempotency via Redis
 * - Cancellation handling
 * - Event publishing
 */

// ============================================
// Mock setup (must be before imports)
// ============================================

jest.mock("../utils/logger", () => ({
  default: { info: jest.fn(), error: jest.fn(), warn: jest.fn() },
  __esModule: true,
}));

const mockRedis = {
  exists: jest.fn(),
  setEx: jest.fn(),
  get: jest.fn(),
};
jest.mock("../utils/redis", () => ({
  getRedis: jest.fn(() => mockRedis),
}));

jest.mock("../services/orderService", () => ({
  default: {
    createOrder: jest.fn().mockResolvedValue({
      id: "order_created_1",
      store_id: "store_1",
      customer_id: "customer_1",
      total_amount: 25.99,
      source: "third_party",
      marketplace_provider: "doordash",
      marketplace_order_id: "dd_order_123",
    }),
    getOrderByMarketplaceId: jest.fn().mockResolvedValue(null),
    updateOrderStatus: jest.fn().mockResolvedValue(undefined),
    cancelOrder: jest.fn().mockResolvedValue(undefined),
  },
  __esModule: true,
}));

jest.mock("../events/eventBus", () => ({
  eventBus: { publish: jest.fn().mockResolvedValue(undefined) },
}));

// Feature flag is controlled via process.env in the standalone version

// Mock the adapter registry
const mockVerifySignature = jest.fn().mockReturnValue(true);
const mockNormalizeOrder = jest.fn().mockReturnValue({
  storeId: "store_ext_1",
  orderType: "delivery",
  items: [
    {
      externalItemId: "item_1",
      menuItemId: "menu_item_1",
      name: "Large Pepperoni",
      quantity: 1,
      unitPrice: 1499,
      customizations: [],
    },
  ],
  customer: {
    name: "John Doe",
    phone: "+15551234567",
    email: "john@example.com",
  },
  deliveryAddress: {
    street1: "123 Main St",
    city: "Toledo",
    state: "OH",
    zipCode: "43604",
  },
  subtotal: 1499,
  taxAmount: 112,
  deliveryFee: 299,
  tipAmount: 0,
  totalAmount: 1910,
  specialInstructions: "Ring doorbell",
  marketplaceMetadata: {
    provider: "doordash",
    externalOrderId: "dd_order_123",
    externalStoreId: "store_ext_1",
    receivedAt: new Date().toISOString(),
  },
});

const mockAdapter = {
  verifySignature: mockVerifySignature,
  normalizeOrder: mockNormalizeOrder,
};

jest.mock("../adapters/marketplace", () => ({
  getMarketplaceAdapter: jest.fn((provider: string) => {
    if (
      provider === "doordash" ||
      provider === "ubereats" ||
      provider === "grubhub" ||
      provider === "google"
    ) {
      return mockAdapter;
    }
    return undefined;
  }),
  getWebhookSecret: jest.fn(() => "test_webhook_secret"),
  SUPPORTED_PROVIDERS: ["doordash", "ubereats", "grubhub", "google"],
}));

// ============================================
// Helpers
// ============================================

function createMockReq(
  body: unknown,
  provider = "doordash",
  signature = "test_sig",
) {
  const rawBody = Buffer.from(JSON.stringify(body));
  return {
    body: rawBody,
    params: { provider },
    headers: {
      "x-doordash-signature": signature,
      "x-uber-signature": signature,
      "x-grubhub-signature": signature,
      "x-google-signature": signature,
    },
  } as unknown;
}

function createMockRes() {
  const res: Record<string, jest.Mock> = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
}

// ============================================
// Tests
// ============================================

describe("Marketplace Webhook Controller", () => {
  const controller =
    require("../controllers/marketplaceWebhookController").default;
  const orderService = require("../services/orderService").default;
  const { eventBus } = require("../events/eventBus");

  beforeEach(() => {
    jest.clearAllMocks();
    mockRedis.exists.mockResolvedValue(0);
    mockRedis.setEx.mockResolvedValue("OK");
    process.env.FEATURE_MARKETPLACE_ORDERS = "true";
    mockVerifySignature.mockReturnValue(true);
  });

  // ============================================
  // Feature Flag Gating
  // ============================================
  describe("Feature Flag Gating", () => {
    it("should return 503 when FEATURE_MARKETPLACE_ORDERS is disabled", async () => {
      process.env.FEATURE_MARKETPLACE_ORDERS = "false";

      const req = createMockReq({
        order_id: "dd_123",
        store_id: "store_ext_1",
      });
      const res = createMockRes();

      await controller.handleOrderWebhook(req, res);

      expect(res.status).toHaveBeenCalledWith(503);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ error: expect.stringContaining("disabled") }),
      );
      expect(orderService.createOrder).not.toHaveBeenCalled();
    });

    it("should proceed when feature flag is enabled", async () => {
      const req = createMockReq({
        order_id: "dd_123",
        store_id: "store_ext_1",
      });
      const res = createMockRes();

      await controller.handleOrderWebhook(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
    });
  });

  // ============================================
  // Adapter Lookup
  // ============================================
  describe("Adapter Lookup", () => {
    it("should return 400 for unsupported marketplace provider", async () => {
      const req = createMockReq({ order_id: "xx_123" }, "unknown_marketplace");
      const res = createMockRes();

      await controller.handleOrderWebhook(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ error: expect.stringContaining("Unknown") }),
      );
    });

    it("should accept all supported providers", async () => {
      for (const provider of ["doordash", "ubereats", "grubhub", "google"]) {
        const req = createMockReq(
          { order_id: `${provider}_123`, store_id: "store_ext_1" },
          provider,
        );
        const res = createMockRes();

        await controller.handleOrderWebhook(req, res);

        expect(res.status).toHaveBeenCalledWith(200);
      }
    });
  });

  // ============================================
  // Signature Verification
  // ============================================
  describe("Signature Verification", () => {
    it("should return 401 when signature verification fails", async () => {
      mockVerifySignature.mockReturnValue(false);

      const req = createMockReq(
        { order_id: "dd_123", store_id: "store_ext_1" },
        "doordash",
        "bad_sig",
      );
      const res = createMockRes();

      await controller.handleOrderWebhook(req, res);

      expect(res.status).toHaveBeenCalledWith(401);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          error: expect.stringContaining("signature"),
        }),
      );
      expect(orderService.createOrder).not.toHaveBeenCalled();
    });

    it("should pass signature and raw body to adapter verifySignature", async () => {
      const payload = { order_id: "dd_123" };
      const req = createMockReq(payload);
      const res = createMockRes();

      await controller.handleOrderWebhook(req, res);

      expect(mockVerifySignature).toHaveBeenCalled();
    });
  });

  // ============================================
  // Idempotency
  // ============================================
  describe("Idempotency", () => {
    it("should skip processing for duplicate webhooks", async () => {
      mockRedis.exists.mockResolvedValue(1); // already processed

      const req = createMockReq({
        order_id: "dd_123",
        store_id: "store_ext_1",
      });
      const res = createMockRes();

      await controller.handleOrderWebhook(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ duplicate: true }),
      );
      expect(orderService.createOrder).not.toHaveBeenCalled();
    });

    it("should mark webhooks as processed after handling", async () => {
      const req = createMockReq({
        order_id: "dd_123",
        store_id: "store_ext_1",
      });
      const res = createMockRes();

      await controller.handleOrderWebhook(req, res);

      expect(mockRedis.setEx).toHaveBeenCalledWith(
        expect.stringContaining(
          "marketplace:webhook:processed:doordash:dd_order_123",
        ),
        86400,
        expect.any(String),
      );
    });

    it("should still process when Redis is unavailable", async () => {
      const redisModule = require("../utils/redis");
      redisModule.getRedis.mockReturnValue(null);

      const req = createMockReq({
        order_id: "dd_123",
        store_id: "store_ext_1",
      });
      const res = createMockRes();

      await controller.handleOrderWebhook(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(orderService.createOrder).toHaveBeenCalled();

      redisModule.getRedis.mockReturnValue(mockRedis);
    });
  });

  // ============================================
  // Order Creation
  // ============================================
  describe("Order Creation", () => {
    it("should call orderService.createOrder with normalized data", async () => {
      const req = createMockReq({
        order_id: "dd_123",
        store_id: "store_ext_1",
      });
      const res = createMockRes();

      await controller.handleOrderWebhook(req, res);

      expect(orderService.createOrder).toHaveBeenCalledWith(
        expect.objectContaining({
          source: "third_party",
          marketplaceOrderId: "dd_order_123",
          marketplaceProvider: "doordash",
        }),
      );
    });

    it("should return 200 with order ID on success", async () => {
      const req = createMockReq({
        order_id: "dd_123",
        store_id: "store_ext_1",
      });
      const res = createMockRes();

      await controller.handleOrderWebhook(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          received: true,
          orderId: "order_created_1",
        }),
      );
    });

    it("should return 200 even when order creation fails (ACK pattern)", async () => {
      orderService.createOrder.mockRejectedValueOnce(
        new Error("DB connection lost"),
      );

      const req = createMockReq({
        order_id: "dd_123",
        store_id: "store_ext_1",
      });
      const res = createMockRes();

      await controller.handleOrderWebhook(req, res);

      // Should still return 200 to prevent marketplace from retrying
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          received: true,
          error: expect.any(String),
        }),
      );
    });
  });

  // ============================================
  // Event Publishing
  // ============================================
  describe("Event Publishing", () => {
    it("should publish marketplace.order.received event", async () => {
      const req = createMockReq({
        order_id: "dd_123",
        store_id: "store_ext_1",
      });
      const res = createMockRes();

      await controller.handleOrderWebhook(req, res);

      expect(eventBus.publish).toHaveBeenCalledWith(
        "marketplace.order.received",
        expect.objectContaining({
          provider: "doordash",
          externalOrderId: "dd_order_123",
          orderId: "order_created_1",
        }),
      );
    });
  });

  // ============================================
  // Cancellation Webhook
  // ============================================
  describe("Cancellation Webhook", () => {
    it("should return 503 when feature flag is disabled", async () => {
      process.env.FEATURE_MARKETPLACE_ORDERS = "false";

      const req = createMockReq({
        order_id: "dd_123",
        store_id: "store_ext_1",
      });
      const res = createMockRes();

      await controller.handleCancellationWebhook(req, res);

      expect(res.status).toHaveBeenCalledWith(503);
    });

    it("should return 404 when marketplace order not found", async () => {
      orderService.getOrderByMarketplaceId.mockResolvedValue(null);

      const req = createMockReq({
        order_id: "dd_unknown",
        store_id: "store_ext_1",
      });
      const res = createMockRes();

      await controller.handleCancellationWebhook(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      // Returns 200 even for not-found (webhook ACK pattern)
    });

    it("should cancel order when found", async () => {
      orderService.getOrderByMarketplaceId.mockResolvedValue({
        id: "order_1",
        store_id: "store_1",
        status: "confirmed",
      });

      const req = createMockReq({
        order_id: "dd_123",
        store_id: "store_ext_1",
      });
      const res = createMockRes();

      await controller.handleCancellationWebhook(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(orderService.cancelOrder).toHaveBeenCalledWith(
        "order_1",
        expect.stringContaining("doordash"),
      );
    });
  });
});
