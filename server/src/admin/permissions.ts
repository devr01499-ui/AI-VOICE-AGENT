/**
 * Claritiy Voice Admin Console — Permissions & Role-Based Access Control (RBAC)
 * Authoritative mapping of administrative permissions to allowed staff roles.
 */

export type StaffRole = 'owner' | 'admin' | 'sales' | 'support' | 'finance';

export type StaffStatus = 'invited' | 'active' | 'disabled';

export type PermissionName =
  | 'customers:view'
  | 'customers:edit'
  | 'customers:suspend'
  | 'customers:restrict'
  | 'customers:restore'
  | 'customers:open_dashboard'
  | 'customers:delete'
  | 'metrics:view'
  | 'payments:view'
  | 'payments:analytics'
  | 'call_content:view'
  | 'minutes:grant'
  | 'minutes:deduct'
  | 'plans:manage'
  | 'plans:assign'
  | 'payment_links:create'
  | 'refunds:manage'
  | 'numbers:activate'
  | 'kyc:reset'
  | 'kyc:recheck'
  | 'security:force_logout'
  | 'security:revoke_keys'
  | 'calls:terminate'
  | 'agents:disable'
  | 'staff:manage'
  | 'settings:manage'
  | 'audit:view'
  | 'exports:csv'
  | 'crm:view'
  | 'crm:edit'
  | 'crm:invoice_approve'
  | 'crm:delete'
  | 'invoices:view'
  | 'invoices:create'
  | 'invoices:record_payment'
  | 'invoices:settings'
  | 'data:test_cleanup'
  | 'email:samples';

export const PERMISSION_ROLE_MAP: Record<PermissionName, readonly StaffRole[]> = {
  // Customer & CRM visibility
  'customers:view': ['owner', 'admin', 'sales', 'support', 'finance'],
  'customers:edit': ['owner', 'admin', 'sales', 'support'],
  'customers:suspend': ['owner', 'admin'],
  'customers:restrict': ['owner', 'admin', 'support'],
  'customers:restore': ['owner', 'admin'],
  // Open the customer's own dashboard through a single-use support link (owner decision 2026-12-12).
  'customers:open_dashboard': ['owner'],
  // Delete a customer account completely (owner request 2026-12-12: "once admin clicks delete user, the data is deleted completely").
  'customers:delete': ['owner', 'admin'],

  // Analytics & Operational Dashboards
  'metrics:view': ['owner', 'admin', 'sales', 'support', 'finance'],

  // Payments & Financials
  'payments:view': ['owner', 'admin', 'finance', 'sales'],
  // Revenue analysis of all payments (totals, months, plans, GST, top customers).
  'payments:analytics': ['owner', 'admin', 'finance'],
  'refunds:manage': ['owner', 'finance'],
  'exports:csv': ['owner', 'admin', 'finance'],

  // Call Content (Transcripts & Recordings) — Restricted to Owner ONLY per Founder Decision #4
  'call_content:view': ['owner'],

  // Minutes Balances
  'minutes:grant': ['owner', 'admin', 'sales', 'support'],
  'minutes:deduct': ['owner', 'admin'],

  // Catalog & Sales Links
  'plans:manage': ['owner', 'admin', 'sales'],
  // Giving a plan without payment (or extending one) is a money action: owner and admin only.
  'plans:assign': ['owner', 'admin'],
  'payment_links:create': ['owner', 'admin', 'sales'],

  // Operations & Compliance
  'numbers:activate': ['owner', 'admin'],
  'kyc:reset': ['owner', 'admin', 'support'],
  // Ask the carrier for a customer's KYC result now (never approves by itself).
  'kyc:recheck': ['owner', 'admin', 'support'],
  'security:force_logout': ['owner', 'admin', 'support'],
  'security:revoke_keys': ['owner', 'admin', 'support'],
  'calls:terminate': ['owner', 'admin', 'support'],
  'agents:disable': ['owner', 'admin', 'support'],

  // System Administration & Team Governance — Restricted strictly to Owner per Founder Decisions #7 & #8
  'staff:manage': ['owner'],
  'settings:manage': ['owner'],
  'audit:view': ['owner', 'admin'],

  // Sales CRM (2026-12-01): admin and employees. Sales move cards, set reminders and request
  // invoices; owner/admin/finance approve invoices; only owner/admin erase a prospect card.
  'crm:view': ['owner', 'admin', 'sales', 'finance'],
  'crm:edit': ['owner', 'admin', 'sales'],
  'crm:invoice_approve': ['owner', 'admin', 'finance'],
  'crm:delete': ['owner', 'admin'],

  // Invoicing (2026-12-02, docs/INVOICING.md). Creating and sending a proforma is limited to the
  // CRM approvers, so sales cannot bypass the four-eyes "request → approve" rule; sales view and
  // download. Offline payments and account linking move money state: owner/admin/finance.
  'invoices:view': ['owner', 'admin', 'finance', 'sales'],
  'invoices:create': ['owner', 'admin', 'finance'],
  'invoices:record_payment': ['owner', 'admin', 'finance'],
  'invoices:settings': ['owner'],

  // Deleting test accounts and test payments (owner request 2026-12-12, docs/TEST_DATA_CLEANUP.md):
  // permanent, so owner only, typed confirmation, audited.
  'data:test_cleanup': ['owner'],

  // Send one of every customer email to an address the owner chooses (System health page).
  'email:samples': ['owner'],
} as const;

/**
 * Validates whether a given staff role possesses the specified permission.
 */
export function hasPermission(role: string, permission: PermissionName): boolean {
  const allowedRoles = PERMISSION_ROLE_MAP[permission];
  if (!allowedRoles) return false;
  return allowedRoles.includes(role as StaffRole);
}

/**
 * Returns an array of all permissions available to a given staff role.
 */
export function getPermissionsForRole(role: string): PermissionName[] {
  return (Object.keys(PERMISSION_ROLE_MAP) as PermissionName[]).filter((perm) =>
    hasPermission(role, perm)
  );
}
