# Marco's Order Service

Production-ready online ordering microservice built with Express 5 and TypeScript. Provides complete order lifecycle management, Stripe payment processing, third-party marketplace aggregation (DoorDash, UberEats, Grubhub, Google), pluggable POS integration, real-time WebSocket updates, and capacity management.

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                    Order Service (Port 3000)                │
│                                                             │
│  ┌──────────┐  ┌──────────────┐  ┌──────────┐  ┌────────┐ │
│  │  Routes   │  │ Controllers  │  │ Services │  │ Events │ │
│  └─────┬────┘  └──────┬───────┘  └─────┬────┘  └───┬────┘ │
│        │              │                │            │      │
│  ┌─────▼──────────────▼────────────────▼────────────▼────┐ │
│  │           WebSocket Handler (real-time updates)       │ │
│  └──────┬────────────────────────────────────────────────┘ │
│         │                                                  │
│  ┌──────▼────────────────────────────────────────────────┐ │
│  │    Marketplace Adapters (DoorDash, UberEats,          │ │
│  │    Grubhub, Google) + POS Adapters (pluggable)        │ │
│  └───────────────────────────────────────────────────────┘ │
└──────────────────────────┬──────────────────────────────────┘
                           │
       ┌───────────────────┼───────────────────┐
       │                   │                   │
┌──────▼──────┐   ┌───────▼───────┐   ┌───────▼───────┐
│  PostgreSQL │   │    Redis      │   │   RabbitMQ    │
│   (orders)  │   │   (cache)     │   │   (events)    │
└─────────────┘   └───────────────┘   └───────────────┘
```

## Features

- **Order Lifecycle Management** - Create, track, update, and cancel orders with full status pipeline
- **Stripe Payment Processing** - PaymentIntents, webhook verification, Apple Pay / Google Pay support
- **Marketplace Aggregation** - Built-in adapters for DoorDash, UberEats, Grubhub, and Google Food Ordering with HMAC signature verification and bidirectional status sync
- **Pluggable POS Integration** - Adapter pattern for connecting to any POS system (mock adapter included)
- **Real-time Updates** - WebSocket server for live order tracking
- **Capacity Management** - Store pause/resume controls, queue depth classification, high-demand indicators
- **Event-Driven Architecture** - RabbitMQ-based event bus for decoupled downstream processing
- **Idempotency** - Redis-backed deduplication for webhooks and order creation (24hr TTL)
- **Observability** - OpenTelemetry distributed tracing and metrics, structured Winston logging
- **Production-Ready** - Kubernetes health probes, graceful shutdown, non-root Docker, Helmet security headers

## Quick Start

```bash
# Clone and install
git clone https://github.com/TYLANDER/marcos-order-service.git
cd marcos-order-service
npm install

# Configure environment
cp .env.example .env
# Edit .env with your DATABASE_URL and STRIPE_SECRET_KEY

# Development (hot reload)
npm run dev

# Production build
npm run build
npm start
```

### Docker

```bash
npm run docker:build
npm run docker:run
```

## API Endpoints

### Orders

| Method  | Endpoint                              | Description             |
| ------- | ------------------------------------- | ----------------------- |
| `POST`  | `/api/v1/orders`                      | Create a new order      |
| `GET`   | `/api/v1/orders`                      | List orders (paginated) |
| `GET`   | `/api/v1/orders/:orderId`             | Get order by ID         |
| `PATCH` | `/api/v1/orders/:orderId/status`      | Update order status     |
| `POST`  | `/api/v1/orders/:orderId/cancel`      | Cancel an order         |
| `GET`   | `/api/v1/orders/:orderId/track`       | Get tracking info       |
| `GET`   | `/api/v1/orders/store/:storeId`       | Get orders by store     |
| `GET`   | `/api/v1/orders/customer/:customerId` | Get orders by customer  |

### Payments (Stripe)

| Method | Endpoint                         | Description                 |
| ------ | -------------------------------- | --------------------------- |
| `POST` | `/api/payments/intent`           | Create Stripe PaymentIntent |
| `POST` | `/api/payments/confirm`          | Confirm payment             |
| `GET`  | `/api/payments/:paymentIntentId` | Get payment status          |
| `POST` | `/api/payments/customer`         | Create Stripe customer      |

### Webhooks

| Method | Endpoint                                 | Description                |
| ------ | ---------------------------------------- | -------------------------- |
| `POST` | `/webhooks/stripe`                       | Stripe payment webhooks    |
| `POST` | `/webhooks/marketplace/:provider`        | Marketplace order webhooks |
| `POST` | `/webhooks/marketplace/:provider/cancel` | Marketplace cancellations  |
| `POST` | `/api/v1/pos`                            | POS system webhooks        |

### Capacity Management

| Method | Endpoint                                  | Description             |
| ------ | ----------------------------------------- | ----------------------- |
| `GET`  | `/api/v1/stores/:storeId/capacity`        | Get store capacity      |
| `POST` | `/api/v1/stores/:storeId/capacity/pause`  | Pause order acceptance  |
| `POST` | `/api/v1/stores/:storeId/capacity/resume` | Resume order acceptance |

### Health & Docs

| Method | Endpoint         | Description                |
| ------ | ---------------- | -------------------------- |
| `GET`  | `/health`        | Detailed health check      |
| `GET`  | `/health/live`   | Kubernetes liveness probe  |
| `GET`  | `/health/ready`  | Kubernetes readiness probe |
| `GET`  | `/api-docs`      | Swagger UI                 |
| `GET`  | `/api-docs.json` | OpenAPI spec (JSON)        |

## Marketplace Integration

The service acts as a unified order aggregation layer for third-party delivery marketplaces, replacing external middleware like OLO/Olo3.

### Supported Providers

| Provider    | Webhook Signature | Status Sync   |
| ----------- | ----------------- | ------------- |
| DoorDash    | HMAC-SHA256       | Bidirectional |
| Uber Eats   | HMAC-SHA256       | Bidirectional |
| Grubhub     | HMAC-SHA256       | Bidirectional |
| Google Food | HMAC-SHA256       | Bidirectional |

### Webhook Flow

1. Marketplace sends webhook to `/webhooks/marketplace/:provider`
2. Service verifies HMAC-SHA256 signature
3. Checks Redis for idempotency (24hr TTL)
4. Normalizes order via provider-specific adapter
5. Creates internal order with `source: 'third_party'`
6. ACKs with HTTP 200 immediately
7. Publishes `marketplace.order.received` event

### Status Sync

When internal order status changes, the service automatically syncs back to the originating marketplace:

| Internal Status  | DoorDash         | UberEats  | Grubhub     | Google           |
| ---------------- | ---------------- | --------- | ----------- | ---------------- |
| confirmed        | CONFIRMED        | ACCEPTED  | CONFIRMED   | CONFIRMED        |
| preparing        | IN_PROGRESS      | PREPARING | IN_PROGRESS | PREPARING        |
| ready            | READY_FOR_PICKUP | READY     | READY       | READY_FOR_PICKUP |
| out_for_delivery | PICKED_UP        | PICKED_UP | EN_ROUTE    | PICKED_UP        |
| completed        | DELIVERED        | DELIVERED | DELIVERED   | DELIVERED        |
| cancelled        | CANCELLED        | CANCELLED | CANCELLED   | CANCELLED        |

### Adding a New Marketplace Provider

1. Create a new adapter in `src/adapters/marketplace/` implementing `MarketplaceOrderAdapter`
2. Register it in `src/adapters/marketplace/index.ts`
3. Add status mapping in `src/types/shared/marketplace.ts`
4. Set webhook secret env var: `{PROVIDER}_WEBHOOK_SECRET`

## POS Integration

The service includes a pluggable POS integration layer using the adapter pattern. New POS providers can be added by implementing the `PosAdapter` interface.

### Architecture

- **Event-driven**: Orders are pushed to POS on the `order.confirmed` event
- **Retry logic**: 3 attempts with exponential backoff for transient failures
- **Menu mapping**: Maps internal SKUs to POS item IDs per store
- **Mock adapter**: Included for development and testing

### Adding a New POS Provider

1. Create an adapter in `src/pos/adapters/` implementing `PosAdapter`
2. Register it via `registerAdapter()` from `posAdapterFactory`
3. Configure per-store via the POS admin API

## Event Bus

The service publishes events to RabbitMQ for downstream consumers:

| Event                        | Trigger                                    |
| ---------------------------- | ------------------------------------------ |
| `order.created`              | New order placed                           |
| `order.confirmed`            | Order confirmed (triggers POS push)        |
| `order.status.changed`       | Status updated (triggers marketplace sync) |
| `order.cancelled`            | Order cancelled                            |
| `order.rated`                | Customer rating received                   |
| `marketplace.order.received` | Marketplace webhook processed              |

## Database Schema

The service uses PostgreSQL with the `ordering` schema. Key tables:

- `ordering.orders` - Order records with full lifecycle tracking
- `ordering.pos_menu_mappings` - SKU-to-POS item ID mappings
- `ordering.store_pos_config` - Per-store POS configuration

Migrations are in `src/db/migrations/`.

## Testing

```bash
# Run all tests
npm test

# Unit tests only
npm run test:unit

# Integration tests (requires Docker for Testcontainers)
npm run test:integration

# Type checking
npm run type-check

# Linting
npm run lint
```

**Test coverage:** 242 tests across 14 suites covering:

- Order capacity management and pause/resume
- Environment variable validation
- Marketplace adapter signature verification and normalization
- Marketplace webhook handling and idempotency
- Stripe payment flows and hardening
- POS service push/retry logic
- POS webhook processing
- POS admin API routes

## Configuration

See [`.env.example`](.env.example) for all configuration options. Key variables:

| Variable                     | Required     | Description                    |
| ---------------------------- | ------------ | ------------------------------ |
| `DATABASE_URL`               | Yes          | PostgreSQL connection string   |
| `STRIPE_SECRET_KEY`          | Yes          | Stripe API key                 |
| `STRIPE_WEBHOOK_SECRET`      | Staging/Prod | Stripe webhook signing secret  |
| `JWT_SECRET`                 | Staging/Prod | JWT signing secret             |
| `REDIS_URL`                  | No           | Redis for caching/idempotency  |
| `RABBITMQ_URL`               | No           | RabbitMQ for event bus         |
| `FEATURE_MARKETPLACE_ORDERS` | No           | Enable marketplace aggregation |

## Tech Stack

| Component     | Technology                        |
| ------------- | --------------------------------- |
| Runtime       | Node.js 18+                       |
| Framework     | Express 5                         |
| Language      | TypeScript 5.9 (strict)           |
| Database      | PostgreSQL                        |
| Cache         | Redis                             |
| Message Queue | RabbitMQ                          |
| Payments      | Stripe                            |
| Real-time     | WebSocket (ws)                    |
| Observability | OpenTelemetry                     |
| Logging       | Winston                           |
| Validation    | Joi                               |
| Auth          | JWT                               |
| API Docs      | Swagger / OpenAPI                 |
| Testing       | Jest + Supertest + Testcontainers |
| Container     | Docker (Alpine, non-root)         |

## Project Structure

```
src/
├── adapters/marketplace/    # DoorDash, UberEats, Grubhub, Google adapters
├── controllers/             # HTTP request handlers
├── db/                      # PostgreSQL connection and migrations
├── events/                  # RabbitMQ event bus
├── middleware/              # Auth, error handling, rate limiting
├── pos/                     # POS integration (adapters, service, webhooks)
├── routes/                  # Express route definitions (OpenAPI documented)
├── services/                # Business logic layer
├── types/                   # TypeScript type definitions
├── utils/                   # Logger, Redis client, tracing, env validation
├── validators/              # Joi schema validation
├── websocket/               # WebSocket handler for real-time updates
├── __tests__/               # Test suites
├── index.ts                 # Express app entry point
├── instrumentation.ts       # OpenTelemetry setup
└── openapi.ts               # Swagger/OpenAPI spec generation
```

## License

MIT
