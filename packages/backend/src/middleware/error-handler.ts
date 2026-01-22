import { Request, Response, NextFunction } from 'express';
import { RuleViolationCode } from '@fantasy-nhl/shared';

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public violations?: RuleViolationCode[],
    public details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function errorHandler(
  err: Error,
  req: Request,
  res: Response,
  next: NextFunction
) {
  console.error('Error:', err);

  if (err instanceof ApiError) {
    return res.status(err.status).json({
      status: err.status,
      code: err.code,
      message: err.message,
      violations: err.violations,
      details: err.details
    });
  }

  // Default server error
  res.status(500).json({
    status: 500,
    code: 'SERVER_ERROR',
    message: 'An unexpected error occurred'
  });
}

// Helper functions for common errors
export function badRequest(message: string, violations?: RuleViolationCode[]) {
  return new ApiError(400, 'INVALID_REQUEST', message, violations);
}

export function unauthorized(message: string = 'Unauthorized') {
  return new ApiError(401, 'UNAUTHENTICATED', message);
}

export function forbidden(message: string = 'Forbidden') {
  return new ApiError(403, 'FORBIDDEN', message);
}

export function notFound(message: string = 'Resource not found') {
  return new ApiError(404, 'NOT_FOUND', message);
}

export function conflict(message: string) {
  return new ApiError(409, 'CONFLICT', message);
}

export function ruleViolation(
  message: string,
  violations: RuleViolationCode[]
) {
  return new ApiError(422, 'RULE_VIOLATION', message, violations);
}
