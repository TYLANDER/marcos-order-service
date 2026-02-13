/**
 * Tracing Utilities
 *
 * Helper functions for adding custom spans and attributes to traces.
 */

import * as api from '@opentelemetry/api';
import { Request, Response, NextFunction } from 'express';

interface TraceContext {
  traceId: string;
  spanId: string;
  traceFlags: number;
}

interface ExtractedTraceContext {
  version: string;
  traceId: string;
  parentSpanId: string;
  traceFlags: number;
  tracestate: string | undefined;
}

// Use a type assertion in the middleware instead of extending Request
// to avoid type conflicts with the global Express.Request augmentation
type TracingRequest = Request & {
  user?: {
    id: string;
    email?: string;
    role?: string;
  };
};

/**
 * Get the current active span
 */
export function getActiveSpan(): api.Span | undefined {
  return api.trace.getActiveSpan();
}

/**
 * Get the current trace context
 */
export function getTraceContext(): TraceContext | null {
  const span = getActiveSpan();
  if (!span) return null;

  const context = span.spanContext();
  return {
    traceId: context.traceId,
    spanId: context.spanId,
    traceFlags: context.traceFlags,
  };
}

/**
 * Add an attribute to the current span
 */
export function setAttribute(key: string, value: api.AttributeValue): void {
  const span = getActiveSpan();
  if (span) {
    span.setAttribute(key, value);
  }
}

/**
 * Add multiple attributes to the current span
 */
export function setAttributes(attributes: api.Attributes): void {
  const span = getActiveSpan();
  if (span) {
    span.setAttributes(attributes);
  }
}

/**
 * Add an event to the current span
 */
export function addEvent(name: string, attributes: api.Attributes = {}): void {
  const span = getActiveSpan();
  if (span) {
    span.addEvent(name, attributes);
  }
}

/**
 * Record an exception on the current span
 */
export function recordException(error: Error): void {
  const span = getActiveSpan();
  if (span) {
    span.recordException(error);
    span.setStatus({ code: api.SpanStatusCode.ERROR, message: error.message });
  }
}

/**
 * Create a new span for an operation
 *
 * @example
 * await withSpan('processOrder', { orderId }, async (span) => {
 *   // Do work here
 *   span.addEvent('step completed');
 * });
 */
export async function withSpan<T>(
  name: string,
  attributes: api.Attributes,
  fn: (span: api.Span) => Promise<T>
): Promise<T> {
  const tracer = api.trace.getTracer('order-service');

  return tracer.startActiveSpan(name, { attributes }, async (span) => {
    try {
      const result = await fn(span);
      span.setStatus({ code: api.SpanStatusCode.OK });
      return result;
    } catch (error) {
      const err = error as Error;
      span.recordException(err);
      span.setStatus({ code: api.SpanStatusCode.ERROR, message: err.message });
      throw error;
    } finally {
      span.end();
    }
  });
}

/**
 * Create a synchronous span
 */
export function withSpanSync<T>(
  name: string,
  attributes: api.Attributes,
  fn: (span: api.Span) => T
): T {
  const tracer = api.trace.getTracer('order-service');

  return tracer.startActiveSpan(name, { attributes }, (span) => {
    try {
      const result = fn(span);
      span.setStatus({ code: api.SpanStatusCode.OK });
      return result;
    } catch (error) {
      const err = error as Error;
      span.recordException(err);
      span.setStatus({ code: api.SpanStatusCode.ERROR, message: err.message });
      throw error;
    } finally {
      span.end();
    }
  });
}

/**
 * Extract W3C trace context from incoming request headers
 */
export function extractTraceContext(
  headers: Record<string, string | string[] | undefined>
): ExtractedTraceContext | null {
  const traceparent = (headers['traceparent'] || headers['Traceparent']) as string | undefined;
  const tracestate = (headers['tracestate'] || headers['Tracestate']) as string | undefined;

  if (!traceparent) return null;

  // Parse W3C traceparent header: version-traceId-spanId-traceFlags
  const parts = traceparent.split('-');
  if (parts.length !== 4) return null;

  return {
    version: parts[0],
    traceId: parts[1],
    parentSpanId: parts[2],
    traceFlags: parseInt(parts[3], 16),
    tracestate,
  };
}

/**
 * Inject trace context into outgoing request headers
 */
export function injectTraceContext(headers: Record<string, string> = {}): Record<string, string> {
  const context = getTraceContext();
  if (!context) return headers;

  const traceparent = `00-${context.traceId}-${context.spanId}-0${context.traceFlags}`;

  return {
    ...headers,
    traceparent,
  };
}

/**
 * Express middleware to add order-specific attributes to spans
 */
export function orderTracingMiddleware(
  req: TracingRequest,
  _res: Response,
  next: NextFunction
): void {
  const span = getActiveSpan();

  if (span) {
    // Add common attributes
    span.setAttribute('http.route', req.route?.path || req.path);
    span.setAttribute('http.user_agent', req.get('User-Agent') || 'unknown');
    span.setAttribute('http.x_platform', req.get('X-Platform') || 'unknown');

    // Add order-specific attributes if available
    if (req.params.orderId) {
      span.setAttribute('order.id', req.params.orderId);
    }
    if (req.params.storeId) {
      span.setAttribute('store.id', req.params.storeId);
    }
    if (req.user) {
      span.setAttribute('user.id', req.user.id);
      span.setAttribute('user.role', req.user.role || 'customer');
    }

    // Extract idempotency key
    const idempotencyKey = req.headers['x-idempotency-key'] as string | undefined;
    if (idempotencyKey) {
      span.setAttribute('order.idempotency_key', idempotencyKey);
    }
  }

  next();
}
