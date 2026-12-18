/**
 * Claritiy-managed numbers & KYC (the old flow: Claritiy buys numbers and runs KYC on its own carrier
 * account) is behind the admin switch platform.switches.managedNumbers, OFF by default since
 * 2026-12-18: customers connect their own carrier account instead (bring your own carrier,
 * docs/BYOC_VOBIZ_ARCHITECTURE.md). While off, new purchases, claims and KYC starts are refused
 * with a message that points to the new flow. The code stays so the switch can bring it back;
 * numbers that already exist keep working either way.
 */
import { Request, Response, NextFunction } from 'express';
import { PlatformConfigService, MANAGED_NUMBERS_OFF_MESSAGE } from '../services/PlatformConfigService';

export async function requireManagedNumbers(_req: Request, res: Response, next: NextFunction): Promise<void> {
  await PlatformConfigService.ensureLoaded().catch(() => {});
  if (PlatformConfigService.getSwitches().managedNumbers) { next(); return; }
  res.status(410).json({ success: false, code: 'MANAGED_NUMBERS_OFF', error: MANAGED_NUMBERS_OFF_MESSAGE, data: { redirect: '/dashboard/numbers' } });
}
