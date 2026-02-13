/**
 * WebSocket Handler for Real-time Order Updates
 *
 * Provides real-time order notifications to connected clients
 * (Order Management Dashboard, KDS displays, etc.)
 */

import WebSocket, { WebSocketServer, RawData } from 'ws';
import { Server as HttpServer, IncomingMessage } from 'http';
import { Socket } from 'net';
import logger from '../utils/logger';
import { getEventBus } from '../events/eventBus';

interface ClientInfo {
  id: string;
  connectedAt: Date;
  ip: string | undefined;
  subscriptions: string[];
  lastPong?: Date;
}

interface WSMessage {
  type: string;
  channels?: string[];
  orderId?: string;
  storeId?: string;
}

interface BroadcastMessage {
  type: string;
  data?: unknown;
  timestamp: string;
  serverTimestamp: number;
}

let wss: WebSocketServer | null = null;
const clients = new Map<WebSocket, ClientInfo>(); // Map of client connections with metadata

/**
 * Initialize WebSocket server
 * @param server - HTTP server to attach to
 */
export function initializeWebSocket(server: HttpServer): WebSocketServer {
  wss = new WebSocketServer({
    server,
    path: '/ws',
    // Verify origin for security
    verifyClient: (
      info: { origin: string; req: IncomingMessage },
      callback: (res: boolean, code?: number, message?: string) => void
    ) => {
      const origin = info.origin || info.req.headers.origin;
      const allowedOrigins = (process.env.ALLOWED_ORIGINS || '*').split(',');

      if (allowedOrigins.includes('*') || (origin && allowedOrigins.includes(origin))) {
        callback(true);
      } else {
        logger.warn('WebSocket connection rejected from origin:', origin);
        callback(false, 403, 'Origin not allowed');
      }
    },
  });

  wss.on('connection', handleConnection);

  // Subscribe to order events from event bus
  subscribeToOrderEvents();

  logger.info('WebSocket server initialized on /ws');
  return wss;
}

/**
 * Handle new WebSocket connection
 */
function handleConnection(ws: WebSocket, req: IncomingMessage): void {
  const clientId = generateClientId();
  const clientInfo: ClientInfo = {
    id: clientId,
    connectedAt: new Date(),
    ip: (req.socket as Socket).remoteAddress,
    subscriptions: ['orders'], // Default subscription
  };

  clients.set(ws, clientInfo);

  logger.info(`WebSocket client connected: ${clientId}`, {
    ip: clientInfo.ip,
    totalClients: clients.size,
  });

  // Send welcome message
  sendToClient(ws, {
    type: 'connected',
    clientId: clientId,
    message: "Connected to Marco's Pizza Order Service",
    timestamp: new Date().toISOString(),
  });

  // Handle incoming messages
  ws.on('message', (message: RawData) => {
    try {
      const data = JSON.parse(message.toString()) as WSMessage;
      handleClientMessage(ws, data, clientInfo);
    } catch (error) {
      logger.error('Error parsing WebSocket message:', error);
      sendToClient(ws, { type: 'error', message: 'Invalid message format' });
    }
  });

  // Handle ping/pong for keepalive
  ws.on('pong', () => {
    clientInfo.lastPong = new Date();
  });

  // Handle disconnect
  ws.on('close', () => {
    logger.info(`WebSocket client disconnected: ${clientId}`, {
      totalClients: clients.size - 1,
    });
    clients.delete(ws);
  });

  // Handle errors
  ws.on('error', (error: Error) => {
    logger.error(`WebSocket error for client ${clientId}:`, error);
    clients.delete(ws);
  });
}

/**
 * Handle messages from clients
 */
function handleClientMessage(ws: WebSocket, data: WSMessage, clientInfo: ClientInfo): void {
  switch (data.type) {
    case 'ping':
      sendToClient(ws, { type: 'pong', timestamp: new Date().toISOString() });
      break;

    case 'subscribe':
      // Subscribe to specific channels (e.g., store-specific orders)
      if (data.channels && Array.isArray(data.channels)) {
        clientInfo.subscriptions = [...new Set([...clientInfo.subscriptions, ...data.channels])];
        sendToClient(ws, {
          type: 'subscribed',
          channels: clientInfo.subscriptions,
        });
      }
      break;

    case 'unsubscribe':
      if (data.channels && Array.isArray(data.channels)) {
        clientInfo.subscriptions = clientInfo.subscriptions.filter(
          (s) => !data.channels!.includes(s)
        );
        sendToClient(ws, {
          type: 'unsubscribed',
          channels: clientInfo.subscriptions,
        });
      }
      break;

    case 'track_order':
      // Subscribe to updates for a specific order (used by customer tracking page)
      if (data.orderId) {
        const orderChannel = `order-${data.orderId}`;
        if (!clientInfo.subscriptions.includes(orderChannel)) {
          clientInfo.subscriptions.push(orderChannel);
        }
        sendToClient(ws, {
          type: 'tracking_started',
          orderId: data.orderId,
          message: 'Now receiving real-time updates for this order',
        });
        logger.info(`Client ${clientInfo.id} tracking order: ${data.orderId}`);
      }
      break;

    case 'untrack_order':
      // Unsubscribe from a specific order
      if (data.orderId) {
        const orderChannel = `order-${data.orderId}`;
        clientInfo.subscriptions = clientInfo.subscriptions.filter((s) => s !== orderChannel);
        sendToClient(ws, {
          type: 'tracking_stopped',
          orderId: data.orderId,
        });
      }
      break;

    case 'track_store':
      // Subscribe to all updates for a store (used by KDS, order management)
      if (data.storeId) {
        const storeChannel = `store-${data.storeId}`;
        if (!clientInfo.subscriptions.includes(storeChannel)) {
          clientInfo.subscriptions.push(storeChannel);
        }
        sendToClient(ws, {
          type: 'store_tracking_started',
          storeId: data.storeId,
        });
        logger.info(`Client ${clientInfo.id} tracking store: ${data.storeId}`);
      }
      break;

    default:
      logger.debug('Unknown WebSocket message type:', data.type);
  }
}

/**
 * Subscribe to order events from event bus
 */
function subscribeToOrderEvents(): void {
  const eventBus = getEventBus();
  if (!eventBus) {
    logger.warn('Event bus not available, WebSocket will not receive order events');
    return;
  }

  // Listen for new orders
  eventBus.on('order.created', (order: unknown) => {
    broadcast({
      type: 'NewOrder',
      data: injectOrderTimestamp(order as Record<string, unknown>),
      timestamp: new Date().toISOString(),
      serverTimestamp: Date.now(), // High-precision timestamp for latency tracking
    });
  });

  // Listen for order updates
  eventBus.on('order.updated', (order: unknown) => {
    broadcast({
      type: 'OrderUpdated',
      data: order,
      timestamp: new Date().toISOString(),
      serverTimestamp: Date.now(),
    });
  });

  // Listen for order status changes
  eventBus.on('order.status_changed', (data: unknown) => {
    broadcast({
      type: 'OrderStatusChanged',
      data: data,
      timestamp: new Date().toISOString(),
      serverTimestamp: Date.now(),
    });
  });

  // Listen for payment updates
  eventBus.on('payment.completed', (data: unknown) => {
    broadcast({
      type: 'PaymentCompleted',
      data: data,
      timestamp: new Date().toISOString(),
      serverTimestamp: Date.now(),
    });
  });

  // Listen for ETA updates
  eventBus.on('eta.updated', (data: Record<string, unknown>) => {
    broadcast({
      type: 'ETAUpdated',
      data: {
        orderId: data.orderId,
        storeId: data.storeId,
        eta: data.eta,
        promiseTimeStatus: data.promiseTimeStatus,
        minutesRemaining: data.minutesRemaining,
        trigger: data.trigger,
      },
      timestamp: new Date().toISOString(),
      serverTimestamp: Date.now(),
    });
  });

  // Listen for promise time changes
  eventBus.on('promise_time.changed', (data: Record<string, unknown>) => {
    broadcast({
      type: 'PromiseTimeChanged',
      data: {
        orderId: data.orderId,
        storeId: data.storeId,
        previousPromisedAt: data.previousPromisedAt,
        newPromisedAt: data.newPromisedAt,
        latestArrivalBy: data.latestArrivalBy,
        reason: data.reason,
        notifyCustomer: data.notifyCustomer,
      },
      timestamp: new Date().toISOString(),
      serverTimestamp: Date.now(),
    });
  });

  // Listen for driver location updates
  eventBus.on('driver.location_updated', (data: Record<string, unknown>) => {
    // Only broadcast to clients subscribed to specific order or store
    // Note: storeId may not always be present on driver location events,
    // so we only filter on store subscription if storeId is provided
    broadcast(
      {
        type: 'DriverLocationUpdated',
        data: {
          orderId: data.orderId,
          storeId: data.storeId, // Include storeId in payload for client-side filtering
          driverId: data.driverId,
          driverName: data.driverName || null,
          location: {
            latitude: data.latitude,
            longitude: data.longitude,
            heading: data.heading,
            speed: data.speed,
          },
          eta: data.eta,
        },
        timestamp: new Date().toISOString(),
        serverTimestamp: Date.now(),
      },
      // Filter to clients tracking this order or store
      (clientInfo: ClientInfo) => {
        // Always allow if tracking the specific order
        if (clientInfo.subscriptions.includes(`order-${data.orderId}`)) {
          return true;
        }
        // Only filter on store subscription if storeId is provided
        if (data.storeId && clientInfo.subscriptions.includes(`store-${data.storeId}`)) {
          return true;
        }
        return false;
      }
    );
  });

  logger.info('WebSocket subscribed to order events');
}

/**
 * Inject server-side timestamp into order data for latency tracking
 * @param order - The order object
 * @returns Order with injected timestamp
 */
function injectOrderTimestamp(order: Record<string, unknown>): Record<string, unknown> {
  return {
    ...order,
    _serverInjectedAt: Date.now(),
  };
}

/**
 * Broadcast message to all connected clients
 */
export function broadcast(
  message: BroadcastMessage,
  filter: ((clientInfo: ClientInfo) => boolean) | null = null
): void {
  const messageStr = JSON.stringify(message);
  let sentCount = 0;

  clients.forEach((clientInfo, ws) => {
    if (ws.readyState === WebSocket.OPEN) {
      // Apply filter if provided
      if (filter && !filter(clientInfo)) return;

      try {
        ws.send(messageStr);
        sentCount++;
      } catch (error) {
        logger.error(`Error broadcasting to client ${clientInfo.id}:`, error);
      }
    }
  });

  logger.debug(`Broadcast sent to ${sentCount} clients:`, message.type);
}

/**
 * Send message to a specific client
 */
function sendToClient(ws: WebSocket, message: Record<string, unknown>): void {
  if (ws.readyState === WebSocket.OPEN) {
    try {
      ws.send(JSON.stringify(message));
    } catch (error) {
      logger.error('Error sending to client:', error);
    }
  }
}

/**
 * Generate unique client ID
 */
function generateClientId(): string {
  return `client_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
}

/**
 * Get WebSocket server stats
 */
export function getStats(): {
  totalConnections: number;
  clients: Array<{
    id: string;
    connectedAt: Date;
    subscriptions: string[];
  }>;
} {
  return {
    totalConnections: clients.size,
    clients: Array.from(clients.values()).map((c) => ({
      id: c.id,
      connectedAt: c.connectedAt,
      subscriptions: c.subscriptions,
    })),
  };
}

interface ExtendedWebSocket extends WebSocket {
  isAlive?: boolean;
}

/**
 * Start heartbeat to detect stale connections
 */
export function startHeartbeat(interval = 30000): NodeJS.Timeout {
  return setInterval(() => {
    if (!wss) return;
    wss.clients.forEach((ws: WebSocket) => {
      const extWs = ws as ExtendedWebSocket;
      if (extWs.isAlive === false) {
        const clientInfo = clients.get(ws);
        logger.info(`Terminating stale WebSocket connection: ${clientInfo?.id}`);
        clients.delete(ws);
        ws.terminate();
        return;
      }

      extWs.isAlive = false;
      ws.ping();
    });
  }, interval);
}
