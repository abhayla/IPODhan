/**
 * A31b / E-c21: the sponsor / escrow / public-issue bank name decision for the TypeScript callers, and the repair plan.
 * The rule itself is bank-name-rule.mjs, shared with the nightly floor, so write, repair and check cannot drift.
 */
import { bankNameWriteViolation } from './bank-name-rule.mjs';

export { BANK_ROLES, bankNameShapeViolation, bankNameWriteViolation } from './bank-name-rule.mjs';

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

/** Pure: which stored rows the repair removes. Never rewrites a name (a joined or misread name cannot be resolved). */
export function planBankNameRepair(rows: readonly BankNameRow[]): BankNameRepairPlan {
  const out: BankNameRepairPlan = { delete: [] };
  for (const row of rows) {
    const reason = bankNameWriteViolation(row.role, row.name);
    if (reason) out.delete.push({ ...row, reason });
  }
  return out;
}
