/**
 * OpenTelemetry Instrumentation
 *
 * This file must be loaded BEFORE the application starts.
 * It sets up distributed tracing and metrics collection.
 *
 * Usage:
 *   node --require ./src/instrumentation.js src/index.js
 *
 * Or in package.json:
 *   "start": "node --require ./src/instrumentation.js src/index.js"
 */

import { NodeSDK } from '@opentelemetry/sdk-node';
import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { Resource } from '@opentelemetry/resources';
import {
  ATTR_SERVICE_NAME,
  ATTR_SERVICE_VERSION,
  SEMRESATTRS_DEPLOYMENT_ENVIRONMENT,
  SEMRESATTRS_SERVICE_NAMESPACE,
} from '@opentelemetry/semantic-conventions';
import { PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';

// Service identification
const serviceName = process.env.OTEL_SERVICE_NAME || 'order-service';
const serviceVersion = process.env.SERVICE_VERSION || '1.0.0';
const environment = process.env.NODE_ENV || 'development';

// OTLP endpoint (defaults to local collector or Azure Monitor)
const otlpEndpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT || 'http://localhost:4318';

// Only enable in production/staging, or when explicitly enabled
const tracingEnabled =
  process.env.OTEL_ENABLED === 'true' || ['production', 'staging'].includes(environment);

if (tracingEnabled) {
  console.log(`OpenTelemetry: Initializing for ${serviceName} v${serviceVersion} (${environment})`);
  console.log(`OpenTelemetry: Exporting to ${otlpEndpoint}`);

  // Resource attributes identify this service
  const resource = new Resource({
    [ATTR_SERVICE_NAME]: serviceName,
    [ATTR_SERVICE_VERSION]: serviceVersion,
    [SEMRESATTRS_DEPLOYMENT_ENVIRONMENT]: environment,
    [SEMRESATTRS_SERVICE_NAMESPACE]: 'marcos-pizza',
  });

  // Trace exporter
  const traceExporter = new OTLPTraceExporter({
    url: `${otlpEndpoint}/v1/traces`,
    headers: {
      // Add Application Insights or other auth headers if needed
      ...(process.env.APPLICATIONINSIGHTS_CONNECTION_STRING && {
        'x-ms-client-request-id': process.env.APPLICATIONINSIGHTS_CONNECTION_STRING,
      }),
    },
  });

  // Metric exporter
  const metricExporter = new OTLPMetricExporter({
    url: `${otlpEndpoint}/v1/metrics`,
  });

  // Create metric reader
  const metricReader = new PeriodicExportingMetricReader({
    exporter: metricExporter,
    exportIntervalMillis: 60000, // Export every minute
  });

  // Configure SDK
  const sdk = new NodeSDK({
    resource,
    traceExporter,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    metricReader: metricReader as any,
    instrumentations: [
      getNodeAutoInstrumentations({
        // Enable specific instrumentations
        '@opentelemetry/instrumentation-http': {
          enabled: true,
          ignoreIncomingRequestHook: (req) => {
            // Ignore health check endpoints to reduce noise
            return req.url?.includes('/health') || false;
          },
        },
        '@opentelemetry/instrumentation-express': {
          enabled: true,
        },
        '@opentelemetry/instrumentation-pg': {
          enabled: true,
          enhancedDatabaseReporting: true,
        },
        '@opentelemetry/instrumentation-redis-4': {
          enabled: true,
        },
        '@opentelemetry/instrumentation-amqplib': {
          enabled: true,
        },
        '@opentelemetry/instrumentation-winston': {
          enabled: true,
        },
        // Disable noisy instrumentations
        '@opentelemetry/instrumentation-fs': {
          enabled: false,
        },
        '@opentelemetry/instrumentation-dns': {
          enabled: false,
        },
      }),
    ],
  });

  // Start the SDK
  sdk.start();

  // Graceful shutdown
  process.on('SIGTERM', () => {
    sdk
      .shutdown()
      .then(() => console.log('OpenTelemetry: Tracing terminated'))
      .catch((error) => console.error('OpenTelemetry: Error shutting down', error))
      .finally(() => process.exit(0));
  });

  process.on('SIGINT', () => {
    sdk
      .shutdown()
      .then(() => console.log('OpenTelemetry: Tracing terminated'))
      .catch((error) => console.error('OpenTelemetry: Error shutting down', error))
      .finally(() => process.exit(0));
  });

  console.log('OpenTelemetry: Instrumentation started');
} else {
  console.log('OpenTelemetry: Tracing disabled (set OTEL_ENABLED=true to enable)');
}
