/**
 * A31b: the one decision on whether a stored sponsor / escrow / public-issue bank name is
 * shaped like a bank name. The advertisement reader before PR 1714 (A31) joined several bank
 * roles into one name ("Axis Bank Limited • Sponsor Banks : HDFC Bank Limited"). The reader is
 * fixed; the stored rows it wrote are found and repaired by scripts/repair-bank-names.ts, and the
 * nightly floor check d_intermediary_bank_names (scripts/lib/detection-floor-checks.mjs) applies
 * this rule AND two more (A31c, split-name signals the repair does not act on, OD-228 keeps the delete set).
 * A parity test keeps the floor a superset of this rule.
 */
export const BANK_ROLES: ReadonlySet<string> = new Set(['SPONSOR_BANK', 'ESCROW_BANK', 'PUBLIC_ISSUE_BANK']);

/** null when the name is fine; otherwise the reason, in words. */
export function bankNameShapeViolation(role: string | null | undefined, name: string | null | undefined): string | null {
  if (!role || !BANK_ROLES.has(role) || typeof name !== 'string') return null;
  if (name.includes(':')) return `${role} name holds a ":" so it carries another role's label`;
  if (/[^\p{L}\p{N}\s&(),'./-]/u.test(name)) return `${role} name holds a separator or symbol character, so a bank list was joined`;
  return null;
}

/**
 * The write-path gate: the OD-228 shape rule above PLUS the symbol-free garble tests. Only the live write uses this; the
 * repair keeps bankNameShapeViolation alone (OD-228 fixes its delete set and a deleted row's blank is permanent on prod).
 */
export function bankNameWriteViolation(role: string | null | undefined, name: string | null | undefined): string | null {
  const shape = bankNameShapeViolation(role, name);
  if (shape) return shape;
  if (!role || !BANK_ROLES.has(role) || typeof name !== 'string') return null;
  return garbledTextViolation(role, name);
}

// A31d: garbles that carry no odd symbol (write path and floor only, not the repair). Real sponsor / escrow / public-issue banks have no digit in their name and no
// stray bracket, and the advertisement text next to the bank (price per unit, role labels) is not part of the name.
// scripts/lib/detection-floor-checks.mjs (checkIntermediaryBankName) repeats these three tests; the parity test keeps them in step.
const NEIGHBOUR_TEXT = /\b(per\s+(unit|share|equity)|price\s+band|face\s+value|sponsor\s+banks?|escrow|refund\s+bank|public\s+(issue|offer))\b/i;

function garbledTextViolation(role: string, name: string): string | null {
  if (/\p{N}/u.test(name)) return `${role} name holds a digit, so it is a misread or joined with other text`;
  let depth = 0;
  for (const ch of name) {
    if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    if (depth < 0) break;
  }
  if (depth !== 0) return `${role} name has an unbalanced bracket, so it was cut or joined mid-text`;
  if (NEIGHBOUR_TEXT.test(name)) return `${role} name holds text from the advertisement beside the bank (a price or a role label)`;
  return null;
}

export interface BankNameRow {
  id: string;
  ipoId: string;
  slug: string | null;
  role: string;
  name: string;
}

export interface BankNameRepairPlan {
  /** Rows to delete, with the reason each was chosen. */
  delete: Array<BankNameRow & { reason: string }>;
}

/** Pure: which stored rows the repair removes. Never rewrites a name (a joined name cannot be attributed to one role). */
export function planBankNameRepair(rows: readonly BankNameRow[]): BankNameRepairPlan {
  const out: BankNameRepairPlan = { delete: [] };
  for (const row of rows) {
    const reason = bankNameShapeViolation(row.role, row.name);
    if (reason) out.delete.push({ ...row, reason });
  }
  return out;
}
