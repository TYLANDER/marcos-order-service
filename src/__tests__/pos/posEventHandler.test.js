/**
 * POS Event Handler Tests
 *
 * Tests for the RabbitMQ subscriber that triggers POS push on order.confirmed.
 * Verifies:
 * - order.confirmed triggers pushOrderToPos when both flags are true
 * - POS_INTEGRATION_ENABLED=false -> no processing
 * - Store has no POS config -> logs info, skips gracefully
 * - pushOrderToPos error -> logged but doesn't crash subscriber
 */

jest.mock('../../events/eventBus', () => ({
  eventBus: {
    subscribe: jest.fn(),
  },
}));

jest.mock('../../pos/posService', () => ({
  pushOrderToPos: jest.fn(),
  getStorePosConfig: jest.fn(),
}));

jest.mock('../../services/orderService', () => {
  return {
    __esModule: true,
    default: {
      getOrderById: jest.fn(),
    },
  };
});

jest.mock('../../utils/logger', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
}));

const { eventBus } = require('../../events/eventBus');
const { pushOrderToPos, getStorePosConfig } = require('../../pos/posService');
const orderService = require('../../services/orderService').default;
const logger = require('../../utils/logger');
const { initPosEventHandler } = require('../../pos/posEventHandler');

describe('POS Event Handler', () => {
  const originalEnv = process.env.POS_INTEGRATION_ENABLED;

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.POS_INTEGRATION_ENABLED;
  });

  afterAll(() => {
    if (originalEnv !== undefined) {
      process.env.POS_INTEGRATION_ENABLED = originalEnv;
    } else {
      delete process.env.POS_INTEGRATION_ENABLED;
    }
  });

  describe('initPosEventHandler', () => {
    it('subscribes to order.confirmed when POS_INTEGRATION_ENABLED=true', async () => {
      process.env.POS_INTEGRATION_ENABLED = 'true';

      await initPosEventHandler();

      expect(eventBus.subscribe).toHaveBeenCalledWith('order.confirmed', expect.any(Function));
    });

    it('does NOT subscribe when POS_INTEGRATION_ENABLED=false', async () => {
      process.env.POS_INTEGRATION_ENABLED = 'false';

      await initPosEventHandler();

      expect(eventBus.subscribe).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('POS integration disabled'));
    });

    it('does NOT subscribe when POS_INTEGRATION_ENABLED is not set', async () => {
      delete process.env.POS_INTEGRATION_ENABLED;

      await initPosEventHandler();

      expect(eventBus.subscribe).not.toHaveBeenCalled();
    });
  });

  describe('order.confirmed event handling', () => {
    let messageHandler;

    beforeEach(async () => {
      process.env.POS_INTEGRATION_ENABLED = 'true';
      await initPosEventHandler();

      // Extract the handler function passed to subscribe
      const subscribeCalls = eventBus.subscribe.mock.calls;
      messageHandler = subscribeCalls[subscribeCalls.length - 1][1];
    });

    it('pushes confirmed order to POS when store has enabled POS config', async () => {
      const mockOrder = {
        id: 'order_1',
        orderNumber: 'MP-001',
        storeId: 'store_1',
        status: 'confirmed',
        items: [],
      };

      getStorePosConfig.mockResolvedValue({
        storeId: 'store_1',
        provider: 'square',
        enabled: true,
        credentials: {},
        menuMappings: [],
        settings: {
          autoAcceptOrders: false,
          syncMenuOnPush: false,
          retryPolicy: { maxAttempts: 3, backoffMs: [1000, 5000, 30000] },
        },
      });

      orderService.getOrderById.mockResolvedValue(mockOrder);
      pushOrderToPos.mockResolvedValue({ success: true, posOrderId: 'sq_123' });

      await messageHandler({ orderId: 'order_1', storeId: 'store_1' });

      expect(getStorePosConfig).toHaveBeenCalledWith('store_1');
      expect(orderService.getOrderById).toHaveBeenCalledWith('order_1');
      expect(pushOrderToPos).toHaveBeenCalledWith(mockOrder, 'store_1');
    });

    it('skips POS push when store has no POS config', async () => {
      getStorePosConfig.mockResolvedValue(null);

      await messageHandler({ orderId: 'order_1', storeId: 'store_no_pos' });

      expect(getStorePosConfig).toHaveBeenCalledWith('store_no_pos');
      expect(orderService.getOrderById).not.toHaveBeenCalled();
      expect(pushOrderToPos).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith(
        expect.stringContaining('no POS config'),
        expect.objectContaining({ storeId: 'store_no_pos' })
      );
    });

    it('skips POS push when store POS config is disabled', async () => {
      getStorePosConfig.mockResolvedValue({
        storeId: 'store_1',
        provider: 'square',
        enabled: false,
        credentials: {},
        menuMappings: [],
        settings: {
          autoAcceptOrders: false,
          syncMenuOnPush: false,
          retryPolicy: { maxAttempts: 3, backoffMs: [1000] },
        },
      });

      await messageHandler({ orderId: 'order_1', storeId: 'store_1' });

      expect(orderService.getOrderById).not.toHaveBeenCalled();
      expect(pushOrderToPos).not.toHaveBeenCalled();
      expect(logger.info).toHaveBeenCalledWith(
        expect.stringContaining('disabled'),
        expect.objectContaining({ storeId: 'store_1' })
      );
    });

    it('logs error but does not crash when pushOrderToPos fails', async () => {
      getStorePosConfig.mockResolvedValue({
        storeId: 'store_1',
        provider: 'square',
        enabled: true,
        credentials: {},
        menuMappings: [],
        settings: {
          autoAcceptOrders: false,
          syncMenuOnPush: false,
          retryPolicy: { maxAttempts: 3, backoffMs: [1000] },
        },
      });

      orderService.getOrderById.mockResolvedValue({
        id: 'order_1',
        orderNumber: 'MP-001',
        storeId: 'store_1',
        status: 'confirmed',
        items: [],
      });

      pushOrderToPos.mockRejectedValue(new Error('Square API unavailable'));

      // This should NOT throw
      await messageHandler({ orderId: 'order_1', storeId: 'store_1' });

      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining('Failed to push order to POS'),
        expect.objectContaining({
          orderId: 'order_1',
          storeId: 'store_1',
          error: 'Square API unavailable',
        })
      );
    });

    it('skips when event is missing orderId', async () => {
      await messageHandler({ storeId: 'store_1' });

      expect(getStorePosConfig).not.toHaveBeenCalled();
      expect(pushOrderToPos).not.toHaveBeenCalled();
    });

    it('skips when event is missing storeId', async () => {
      await messageHandler({ orderId: 'order_1' });

      expect(getStorePosConfig).not.toHaveBeenCalled();
      expect(pushOrderToPos).not.toHaveBeenCalled();
    });

    it('handles order not found gracefully', async () => {
      getStorePosConfig.mockResolvedValue({
        storeId: 'store_1',
        provider: 'square',
        enabled: true,
        credentials: {},
        menuMappings: [],
        settings: {
          autoAcceptOrders: false,
          syncMenuOnPush: false,
          retryPolicy: { maxAttempts: 3, backoffMs: [1000] },
        },
      });

      orderService.getOrderById.mockResolvedValue(null);

      await messageHandler({ orderId: 'order_missing', storeId: 'store_1' });

      expect(pushOrderToPos).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('Order not found'),
        expect.objectContaining({ orderId: 'order_missing' })
      );
    });
  });
});
