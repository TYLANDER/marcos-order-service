/**
 * OpenAPI (Swagger) Configuration
 *
 * Generates OpenAPI 3.0 specification from JSDoc annotations
 */

import swaggerJsdoc from 'swagger-jsdoc';

interface SwaggerOptions {
  definition: {
    openapi: string;
    info: {
      title: string;
      version: string;
      description: string;
      contact: {
        name: string;
        email: string;
      };
      license: {
        name: string;
      };
    };
    servers: Array<{
      url: string;
      description: string;
    }>;
    tags: Array<{
      name: string;
      description: string;
    }>;
    components: {
      securitySchemes: Record<string, unknown>;
      schemas: Record<string, unknown>;
      responses: Record<string, unknown>;
    };
  };
  apis: string[];
}

const options: SwaggerOptions = {
  definition: {
    openapi: '3.0.3',
    info: {
      title: "Marco's Pizza Order Service API",
      version: '1.0.0',
      description:
        "Order management API for the Marco's Pizza platform. Handles order creation, status management, payments, and real-time updates.",
      contact: {
        name: "Marco's Pizza Platform Team",
        email: 'platform@marcos.pizza',
      },
      license: {
        name: 'Proprietary',
      },
    },
    servers: [
      {
        url: 'http://localhost:3000',
        description: 'Local development server',
      },
      {
        url: 'https://api.marcos.app',
        description: 'Staging server (via Cloudflare Tunnel)',
      },
      {
        url: 'https://staging-api.marcos.app',
        description: 'Staging server (alternate URL)',
      },
      {
        url: 'https://api.marcospizza.com',
        description: 'Production server (future)',
      },
    ],
    tags: [
      {
        name: 'Orders',
        description: 'Order management endpoints',
      },
      {
        name: 'Payments',
        description: 'Payment processing endpoints',
      },
      {
        name: 'Health',
        description: 'Service health checks',
      },
    ],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
        },
        apiKey: {
          type: 'apiKey',
          in: 'header',
          name: 'X-API-Key',
        },
      },
      schemas: {
        Order: {
          type: 'object',
          properties: {
            id: {
              type: 'string',
              format: 'uuid',
              description: 'Unique order identifier',
            },
            orderNumber: {
              type: 'string',
              description: 'Human-readable order number',
            },
            storeId: {
              type: 'string',
              format: 'uuid',
              description: 'Store handling the order',
            },
            customerId: {
              type: 'string',
              format: 'uuid',
              nullable: true,
              description: 'Customer ID (null for guest orders)',
            },
            orderType: {
              type: 'string',
              enum: ['delivery', 'pickup', 'dine_in'],
            },
            status: {
              type: 'string',
              enum: [
                'pending',
                'pending_payment',
                'confirmed',
                'preparing',
                'ready',
                'out_for_delivery',
                'completed',
                'cancelled',
              ],
            },
            items: {
              type: 'array',
              items: {
                $ref: '#/components/schemas/OrderItem',
              },
            },
            subtotal: {
              type: 'number',
              format: 'double',
            },
            taxAmount: {
              type: 'number',
              format: 'double',
            },
            deliveryFee: {
              type: 'number',
              format: 'double',
            },
            tipAmount: {
              type: 'number',
              format: 'double',
            },
            totalAmount: {
              type: 'number',
              format: 'double',
            },
            paymentStatus: {
              type: 'string',
              enum: ['pending', 'succeeded', 'failed', 'refunded'],
            },
            createdAt: {
              type: 'string',
              format: 'date-time',
            },
            updatedAt: {
              type: 'string',
              format: 'date-time',
            },
          },
        },
        OrderItem: {
          type: 'object',
          properties: {
            id: {
              type: 'string',
              format: 'uuid',
            },
            menuItemId: {
              type: 'string',
              format: 'uuid',
            },
            name: {
              type: 'string',
            },
            quantity: {
              type: 'integer',
              minimum: 1,
            },
            unitPrice: {
              type: 'number',
              format: 'double',
            },
            totalPrice: {
              type: 'number',
              format: 'double',
            },
            customizations: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  type: { type: 'string' },
                  name: { type: 'string' },
                  price: { type: 'number' },
                },
              },
            },
            specialInstructions: {
              type: 'string',
              nullable: true,
            },
          },
        },
        CreateOrderRequest: {
          type: 'object',
          required: ['storeId', 'items', 'orderType'],
          properties: {
            storeId: {
              type: 'string',
              format: 'uuid',
            },
            customerId: {
              type: 'string',
              format: 'uuid',
              nullable: true,
            },
            orderType: {
              type: 'string',
              enum: ['delivery', 'pickup', 'dine_in'],
            },
            items: {
              type: 'array',
              items: {
                type: 'object',
                required: ['menuItemId', 'quantity'],
                properties: {
                  menuItemId: { type: 'string' },
                  variationId: { type: 'string' },
                  quantity: { type: 'integer', minimum: 1 },
                  customizations: { type: 'array' },
                  specialInstructions: { type: 'string' },
                },
              },
            },
            deliveryAddress: {
              type: 'object',
              properties: {
                streetAddress: { type: 'string' },
                streetAddress2: { type: 'string' },
                city: { type: 'string' },
                state: { type: 'string' },
                zipCode: { type: 'string' },
              },
            },
            contactPhone: {
              type: 'string',
            },
            tipAmount: {
              type: 'number',
            },
            promoCode: {
              type: 'string',
            },
            specialInstructions: {
              type: 'string',
            },
          },
        },
        PaymentIntent: {
          type: 'object',
          properties: {
            id: {
              type: 'string',
              description: 'Stripe PaymentIntent ID',
            },
            clientSecret: {
              type: 'string',
              description: 'Client secret for Stripe SDK',
            },
            status: {
              type: 'string',
              enum: [
                'requires_payment_method',
                'requires_confirmation',
                'requires_action',
                'processing',
                'succeeded',
                'canceled',
              ],
            },
            amount: {
              type: 'integer',
              description: 'Amount in cents',
            },
            currency: {
              type: 'string',
              default: 'usd',
            },
          },
        },
        ApiResponse: {
          type: 'object',
          properties: {
            success: {
              type: 'boolean',
            },
            data: {
              type: 'object',
            },
            error: {
              type: 'string',
            },
            code: {
              type: 'string',
            },
          },
        },
        Error: {
          type: 'object',
          properties: {
            success: {
              type: 'boolean',
              example: false,
            },
            error: {
              type: 'string',
            },
            code: {
              type: 'string',
            },
            details: {
              type: 'object',
            },
          },
        },
      },
      responses: {
        NotFound: {
          description: 'Resource not found',
          content: {
            'application/json': {
              schema: {
                $ref: '#/components/schemas/Error',
              },
            },
          },
        },
        Unauthorized: {
          description: 'Missing or invalid authentication',
          content: {
            'application/json': {
              schema: {
                $ref: '#/components/schemas/Error',
              },
            },
          },
        },
        ValidationError: {
          description: 'Invalid request data',
          content: {
            'application/json': {
              schema: {
                $ref: '#/components/schemas/Error',
              },
            },
          },
        },
      },
    },
  },
  apis: ['./src/routes/*.ts', './src/controllers/*.ts'],
};

const swaggerSpec = swaggerJsdoc(options);

export default swaggerSpec;
