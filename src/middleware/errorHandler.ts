import { Request, Response, NextFunction, ErrorRequestHandler } from 'express';
import logger from '../utils/logger';

interface AppError extends Error {
  status?: number;
  code?: string;
  errors?: unknown[];
}

const errorHandler: ErrorRequestHandler = (
  err: AppError,
  req: Request,
  res: Response,
  _next: NextFunction
): void => {
  // Log error
  logger.error('Request error', {
    error: err.message,
    stack: err.stack,
    method: req.method,
    path: req.path,
    body: req.body,
    ip: req.ip,
  });

  // Don't leak error details in production
  const isDevelopment = process.env.NODE_ENV === 'development';

  // Handle specific error types
  if (err.name === 'ValidationError') {
    res.status(400).json({
      success: false,
      message: 'Validation error',
      errors: isDevelopment ? err.errors : undefined,
    });
    return;
  }

  if (err.name === 'UnauthorizedError') {
    res.status(401).json({
      success: false,
      message: 'Unauthorized',
    });
    return;
  }

  if (err.code === '23505') {
    // PostgreSQL unique violation
    res.status(409).json({
      success: false,
      message: 'Resource already exists',
    });
    return;
  }

  if (err.code === '23503') {
    // PostgreSQL foreign key violation
    res.status(400).json({
      success: false,
      message: 'Invalid reference',
    });
    return;
  }

  // Default error
  res.status(err.status || 500).json({
    success: false,
    message: err.message || 'Internal server error',
    ...(isDevelopment && { stack: err.stack }),
  });
};

export default errorHandler;
