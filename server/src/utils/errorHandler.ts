// ─────────────────────────────────────────────
// Voice Runtime Engine — Global Error Handler
// ─────────────────────────────────────────────

import type { Request, Response, NextFunction } from 'express';
import { AppError, ValidationError } from '../types/errors';
import { logger } from './logger';
import { env } from '../config/env';
import { scrubCarrierNames } from './whiteLabel';

/**
 * Standardised error-response envelope returned to every client.
 */
interface ErrorResponseBody {
  success: false;
  error: {
    code: string;
    message: string;
    requestId: string;
    details?: Array<{ field: string; message: string }>;
  };
}

/** Errors the body parser (body-parser / raw-body) raises for a request the caller got wrong. */
const BODY_PARSER_ERRORS: Readonly<Record<string, { status: number; code: string; message: string }>> = {
  'entity.parse.failed': { status: 400, code: 'INVALID_JSON', message: 'The request body is not valid JSON.' },
  'entity.too.large': { status: 413, code: 'PAYLOAD_TOO_LARGE', message: 'The request body is too large.' },
  'encoding.unsupported': { status: 415, code: 'UNSUPPORTED_ENCODING', message: 'The request body encoding is not supported.' },
  'charset.unsupported': { status: 415, code: 'UNSUPPORTED_CHARSET', message: 'The request body character set is not supported.' },
  'request.size.invalid': { status: 400, code: 'INVALID_BODY_SIZE', message: 'The request body size does not match its Content-Length.' },
  'request.aborted': { status: 400, code: 'REQUEST_ABORTED', message: 'The request was aborted before its body arrived.' },
  'parameters.too.many': { status: 413, code: 'TOO_MANY_PARAMETERS', message: 'The request has too many form fields.' },
};

/**
 * Express error-handling middleware (4-arity signature).
 *
 * Must be registered **after** all route handlers so Express forwards
 * unhandled errors here.
 *
 * Behaviour:
 * 1. {@link ValidationError} → 400 with field-level `details`.
 * 2. Any other {@link AppError} → its declared `statusCode` + `code`.
 * 3. Unknown / non-operational errors → 500 with a generic message and full
 *    stack trace logged at `error` level.
 *
 * Every response includes the `requestId` from the upstream
 * {@link requestIdMiddleware} for end-to-end tracing.
 */
export function errorHandler(
  err: Error,
  req: Request,
  res: Response,
  _next: NextFunction
): void {
  const requestId =
    (typeof req.headers['x-request-id'] === 'string'
      ? req.headers['x-request-id']
      : '') || 'unknown';

  // ── Validation errors (400) ──────────────────
  if (err.name === 'ZodError' || (err && typeof err === 'object' && Array.isArray((err as any).issues))) {
    const zodErr = err as any;
    const details = zodErr.issues?.map((i: any) => ({
      field: Array.isArray(i.path) ? i.path.join('.') : String(i.path || ''),
      message: i.message,
    })) || [];
    const message = details.map((d: any) => `${d.field ? d.field + ': ' : ''}${d.message}`).join('; ') || 'Validation failed';

    res.status(400).json({
      success: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: `Validation failed: ${message}`,
        requestId,
        details,
      },
      message: `Validation failed: ${message}`,
    });
    return;
  }

  if (err instanceof ValidationError || (err && typeof err === 'object' && 'details' in err && (err as any).code === 'VALIDATION_ERROR')) {
    const vErr = err as any;
    const body: ErrorResponseBody = {
      success: false,
      error: {
        code: vErr.code || 'VALIDATION_ERROR',
        message: scrubCarrierNames(String(vErr.message || '')),
        requestId,
        details: Array.isArray(vErr.details)
          ? vErr.details.map((d: any) => ({ ...d, message: scrubCarrierNames(String(d?.message ?? '')) }))
          : vErr.details,
      },
    };

    logger.warn('Validation error', {
      requestId,
      code: vErr.code || 'VALIDATION_ERROR',
      details: vErr.details,
    });

    res.status(vErr.statusCode || 400).json(body);
    return;
  }

  // ── Known operational errors ─────────────────
  if (err instanceof AppError || (err && typeof err === 'object' && 'statusCode' in err && 'code' in err)) {
    const appErr = err as any;
    // A carrier's own failure text is for our logs, not the customer (audit #95: it carried the
    // carrier's name and raw provider details).
    const isStaffRoute = String(req.originalUrl || '').startsWith('/api/v2/admin');
    const isProviderError = appErr.code === 'PROVIDER_ERROR' && !isStaffRoute;
    if (isProviderError) {
      logger.warn('Provider error', { requestId, provider: appErr.provider, message: appErr.message });
    }
    const body: ErrorResponseBody = {
      success: false,
      error: {
        code: appErr.code,
        message: isProviderError
          ? `Our calling carrier could not complete this request. Please try again in a moment; if it keeps happening, contact support with reference ${requestId}.`
          : scrubCarrierNames(String(appErr.message || '')),
        requestId,
      },
    };

    // A refused origin is already logged once a minute per origin (index.ts logBlockedOrigin), so
    // a refused request is not logged again here (owner logs 2026-11-26: per-request lines, and
    // then error-level stack traces, flooded the log).
    if (appErr.code === 'CORS_ORIGIN_BLOCKED') {
      // nothing more to log
    } else if (appErr.isOperational !== false) {
      logger.warn('Operational error', {
        requestId,
        code: appErr.code,
        statusCode: appErr.statusCode,
      });
    } else {
      logger.error('Non-operational AppError', {
        requestId,
        code: appErr.code,
        statusCode: appErr.statusCode,
        stack: appErr.stack,
      });
    }

    res.status(appErr.statusCode).json(body);
    return;
  }

  // ── Unreadable request bodies (security sweep 2026-12-03) ──
  // The body parser rejects broken JSON, over-size bodies and unknown encodings with a 4xx error that
  // has no `code`. They used to fall through to the 500 branch below, so anyone could fill the error
  // log (and the error-spike alert) with stack traces by posting `{"a":`. They are the caller's fault:
  // answer with the parser's own status and log one short warning.
  const bodyErr = BODY_PARSER_ERRORS[String((err as any)?.type || '')];
  if (bodyErr) {
    logger.warn('Unreadable request body', { requestId, type: (err as any).type, path: req.path });
    res.status(bodyErr.status).json({
      success: false,
      error: { code: bodyErr.code, message: bodyErr.message, requestId },
    } satisfies ErrorResponseBody);
    return;
  }

  // ── Unexpected / unknown errors (500) ────────
  const refCode = `ERR-500-${Date.now()}`;
  logger.error(`Unhandled error [${refCode}]`, {
    requestId,
    name: err.name,
    message: err.message,
    stack: err.stack,
    refCode,
  });

  const isProd = env.NODE_ENV === 'production';
  const displayMessage = isProd
    ? `An unexpected error occurred. Please contact support with reference: ${refCode}`
    : `An unexpected error occurred: ${err.message || 'Internal server error'} (Reference: ${refCode})`;

  const body: ErrorResponseBody = {
    success: false,
    error: {
      code: 'INTERNAL_ERROR',
      message: displayMessage,
      requestId,
    },
  };

  res.status(500).json(body);
}

export { AppError, ValidationError };

