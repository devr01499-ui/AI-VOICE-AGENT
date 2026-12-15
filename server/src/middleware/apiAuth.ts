import { Request, Response, NextFunction } from 'express';
import { prisma } from '../lib/prisma';
import crypto from 'crypto';
import { hasActivePaidPlan, INTEGRATIONS_PAID_PLAN_MESSAGE } from './planValidation';

export interface ApiAuthenticatedRequest extends Request {
  userId?: string;
  apiKeyId?: string;
  scopes?: string[];
}

/**
 * Middleware to authenticate external requests using an API Key.
 * Expects the 'Authorization' header to be in the format: 'Bearer blna_live_...'
 */
export const requireApiKey = async (req: ApiAuthenticatedRequest, res: Response, next: NextFunction): Promise<void> => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ success: false, error: 'Missing or invalid Authorization header' });
    return;
  }

  const token = authHeader.split(' ')[1];
  if (!token) {
    res.status(401).json({ success: false, error: 'Missing API key' });
    return;
  }

  try {
    // Hash the incoming token
    const keyHash = crypto.createHash('sha256').update(token).digest('hex');

    // Find active key
    const apiKey = await prisma.apiKey.findFirst({
      where: {
        keyHash,
        isActive: true,
      },
    });

    if (!apiKey) {
      res.status(401).json({ success: false, error: 'Invalid or revoked API key' });
      return;
    }

    // Check expiration if applicable
    if (apiKey.expiresAt && apiKey.expiresAt < new Date()) {
      res.status(401).json({ success: false, error: 'API key has expired' });
      return;
    }

    // Update last used asynchronously
    prisma.apiKey.update({
      where: { id: apiKey.id },
      data: { lastUsedAt: new Date() }
    }).catch(() => {});

    // Check account status of the API key owner
    const ownerUser = await prisma.user.findUnique({
      where: { id: apiKey.userId },
      select: { accountStatus: true, suspendedReason: true, accountType: true, email: true, planExpiresAt: true },
    });

    if (!ownerUser) {
      res.status(401).json({ success: false, error: 'Invalid or revoked API key' });
      return;
    }

    if (ownerUser?.accountStatus === 'suspended') {
      res.status(403).json({
        success: false,
        error: 'ACCOUNT_SUSPENDED',
        message: 'The account owning this API key has been suspended.',
        reason: ownerUser.suspendedReason || 'Administrative hold',
        contactSupport: 'support@claritiy.com',
      });
      return;
    }

    if (ownerUser?.accountStatus === 'restricted' && req.method !== 'GET') {
      res.status(403).json({
        success: false,
        error: 'ACCOUNT_RESTRICTED',
        message: 'The account owning this API key is currently restricted. Mutating actions are blocked.',
        contactSupport: 'support@claritiy.com',
      });
      return;
    }

    // API access is a paid-plan feature (owner decision 2026-12-15): a key stops working when the
    // plan lapses and works again after the next purchase. Listing/revoking keys in the dashboard
    // stays possible.
    if (!hasActivePaidPlan(ownerUser)) {
      res.status(403).json({ success: false, code: 'PAID_PLAN_REQUIRED', error: INTEGRATIONS_PAID_PLAN_MESSAGE });
      return;
    }

    // Attach to request
    req.userId = apiKey.userId;
    req.apiKeyId = apiKey.id;
    try {
      req.scopes = JSON.parse(apiKey.scopes);
    } catch {
      req.scopes = [];
    }

    next();
  } catch (err) {
    res.status(500).json({ success: false, error: 'Internal server error during authentication' });
  }
};
