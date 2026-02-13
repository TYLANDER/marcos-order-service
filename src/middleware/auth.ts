import { Request, Response, NextFunction, RequestHandler } from 'express';
import jwt from 'jsonwebtoken';
import logger from '../utils/logger';

interface JwtPayload {
  id: string;
  email: string;
  role: string;
}

export interface AuthenticatedRequest extends Request {
  user?: JwtPayload;
}

interface AuthOptions {
  required?: boolean;
  roles?: string[];
}

export const authenticate = (options: AuthOptions = {}): RequestHandler => {
  return (req: Request, res: Response, next: NextFunction): void => {
    const { required = true, roles = [] } = options;
    const authReq = req as AuthenticatedRequest;

    // Extract token from header
    const authHeader = req.headers.authorization;
    const token = authHeader && authHeader.startsWith('Bearer ') ? authHeader.substring(7) : null;

    if (!token) {
      if (required) {
        res.status(401).json({
          success: false,
          message: 'Authentication required',
        });
        return;
      }
      // Optional auth - continue without user
      next();
      return;
    }

    try {
      // Verify token
      const decoded = jwt.verify(token, process.env.JWT_SECRET || 'dev-secret') as JwtPayload;
      authReq.user = decoded;

      // Check roles if specified
      if (roles.length > 0 && !roles.includes(decoded.role)) {
        res.status(403).json({
          success: false,
          message: 'Insufficient permissions',
        });
        return;
      }

      next();
    } catch (error) {
      const err = error as Error;
      if (err.name === 'JsonWebTokenError') {
        res.status(401).json({
          success: false,
          message: 'Invalid token',
        });
        return;
      }
      if (err.name === 'TokenExpiredError') {
        res.status(401).json({
          success: false,
          message: 'Token expired',
        });
        return;
      }

      logger.error('Auth error:', error);
      res.status(500).json({
        success: false,
        message: 'Authentication error',
      });
    }
  };
};
