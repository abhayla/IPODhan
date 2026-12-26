/**
 * A31b / E-c21: the sponsor / escrow / public-issue bank name decision for the TypeScript callers, and the repair plan.
 * The rule itself is bank-name-rule.mjs, shared with the nightly floor, so write, repair and check cannot drift.
 */
import { bankNameWriteViolation, splitJoinedBankName } from './bank-name-rule.mjs';

export { BANK_ROLES, bankNameShapeViolation, bankNameWriteViolation, splitJoinedBankName, bankNamesIn } from './bank-name-rule.mjs';

export interface BankNameRow {
  id: string;
  ipoId: string;
  slug: string | null;
  role: string;
  name: string;
}

export interface BankNameRepairPlan {
  /** Joined names that are two registered banks: the row is replaced by one row per bank, same role. */
  replace: Array<BankNameRow & { reason: string; names: string[] }>;
  /** Rows to delete, with the reason each was chosen. */
  delete: Array<BankNameRow & { reason: string }>;
}

/** Pure: which stored rows the repair splits or removes. A misread name is never corrected. */
export function planBankNameRepair(rows: readonly BankNameRow[]): BankNameRepairPlan {
  const out: BankNameRepairPlan = { replace: [], delete: [] };
  for (const row of rows) {
    const reason = bankNameWriteViolation(row.role, row.name);
    if (!reason) continue;
    const names = splitJoinedBankName(row.role, row.name);
    if (names) out.replace.push({ ...row, reason, names });
    else out.delete.push({ ...row, reason });
  }
  return out;
}
