/**
 * Type declarations for external modules without types
 * Most module declarations have been removed as the codebase is now TypeScript
 */

// Extend Express Request with user property
declare global {
  namespace Express {
    interface Request {
      user?: {
        id: string;
        email: string;
        role: string;
      };
    }
  }
}

export {};
