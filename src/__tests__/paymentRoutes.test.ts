import express from 'express';
import request from 'supertest';

jest.mock('../controllers/paymentController', () => ({
  default: {
    createPaymentIntent: jest.fn(),
    confirmPayment: jest.fn(),
    getPaymentStatus: jest.fn(),
    attachPaymentMethod: jest.fn(),
    listPaymentMethods: jest.fn(),
    createCustomer: jest.fn(),
  },
  __esModule: true,
}));

jest.mock('../middleware/auth', () => ({
  authenticate: jest.fn(() => (_req: any, _res: any, next: any) => next()),
}));

function createApp() {
  const paymentRoutes = require('../routes/paymentRoutes').default;
  const app = express();
  app.use(express.json());
  app.use('/api/payments', paymentRoutes);
  return app;
}

describe('GET /api/payments/health', () => {
  const originalEnv = process.env.NODE_ENV;

  afterEach(() => {
    if (originalEnv !== undefined) {
      process.env.NODE_ENV = originalEnv;
    } else {
      delete process.env.NODE_ENV;
    }
    jest.resetModules();
  });

  it('should expose config details in development', async () => {
    process.env.NODE_ENV = 'development';
    jest.resetModules();
    const app = createApp();

    const res = await request(app).get('/api/payments/health');

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('OK');
    expect(res.body.service).toBe('payments');
    expect(res.body).toHaveProperty('stripeConfigured');
    expect(res.body).toHaveProperty('endpoints');
    expect(res.body.endpoints).toEqual(
      expect.objectContaining({
        createIntent: 'POST /api/payments/intent',
        confirm: 'POST /api/payments/confirm',
      })
    );
  });

  it('should redact config in production', async () => {
    process.env.NODE_ENV = 'production';
    jest.resetModules();
    const app = createApp();

    const res = await request(app).get('/api/payments/health');

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('OK');
    expect(res.body.service).toBe('payments');
    expect(res.body).not.toHaveProperty('stripeConfigured');
    expect(res.body).not.toHaveProperty('endpoints');
  });

  it('should redact config in staging', async () => {
    process.env.NODE_ENV = 'staging';
    jest.resetModules();
    const app = createApp();

    const res = await request(app).get('/api/payments/health');

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('OK');
    expect(res.body.service).toBe('payments');
    expect(res.body).not.toHaveProperty('stripeConfigured');
    expect(res.body).not.toHaveProperty('endpoints');
  });

  it('should expose config when NODE_ENV is not set', async () => {
    delete process.env.NODE_ENV;
    jest.resetModules();
    const app = createApp();

    const res = await request(app).get('/api/payments/health');

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('OK');
    expect(res.body.service).toBe('payments');
    expect(res.body).toHaveProperty('stripeConfigured');
    expect(res.body).toHaveProperty('endpoints');
  });
});
