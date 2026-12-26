/**
 * E-bank-names-misread-reread: what a bank role holds when its read name failed the bank check. The
 * names then come from the same IPO's offer document (RHP or prospectus), even though the advert
 * outranks it for this table. The exception covers that one role: every row that passes the check
 * stays exactly as stored, and a role nothing failed on is never touched.
 */
import { rowKeyForName } from '@ipodhan/shared/utils/company-name-normalizer';
import { BANK_ROLES, bankNameWriteViolation } from './bank-name-shape.js';
import type { TableReceipt } from './financial-document-rank.js';

export interface BankRow {
  role: string;
  name: string;
}

/** `field_extraction_failures.rule_id` of a bank name the write refused. */
export const BANK_NAME_HOLD_RULE = 'DOC_HOLD:BANK_NAME';

export const OFFER_DOCUMENT_BANK_TYPES: ReadonlySet<string> = new Set(['PROSPECTUS', 'RHP']);

const passes = (row: BankRow): boolean => bankNameWriteViolation(row.role, row.name) === null;
const nameKey = (row: BankRow): string => rowKeyForName(row.name) ?? '';

/** The names the offer document itself printed, from its receipts; a prospectus beats the RHP, role by role. */
export function offerDocumentBanksFromReceipts(receipts: readonly TableReceipt[]): BankRow[] {
  const out: BankRow[] = [];
  for (const role of BANK_ROLES) {
    for (const docType of OFFER_DOCUMENT_BANK_TYPES) {
      const names = receipts
        .filter((r) => r.fieldName === 'name' && r.rowKey.startsWith(`${role}:`) && r.document.docType === docType)
        .map((r) => ({ role, name: String(r.value ?? '') }))
        .filter((r) => r.name !== '' && passes(r));
      if (names.length === 0) continue;
      out.push(...names);
      break;
    }
  }
  return out;
}

/** Roles some document printed a name for that fails the check. */
export function failedBankRolesInReceipts(receipts: readonly TableReceipt[]): string[] {
  return [...BANK_ROLES].filter((role) =>
    receipts.some(
      (r) => r.fieldName === 'name' && r.rowKey.startsWith(`${role}:`) && typeof r.value === 'string' && !passes({ role, name: r.value })
    )
  );
}

export interface BankRoleFillInput<S extends BankRow, D extends BankRow> {
  /** A higher document keeps the stored list, so this document's own rows are not written. */
  keptOut: boolean;
  stored: readonly S[];
  /** The list this document would write. */
  candidate: readonly D[];
  offer: readonly D[];
  /** Roles whose name was read and failed the check (this read, a receipt, or an open refusal). */
  refusedRoles: ReadonlySet<string>;
}

export interface BankRoleFill<S, D> {
  rows: Array<S | D>;
  /** The roles this fill changed. */
  roles: string[];
  /** The rows taken from the offer document. */
  added: D[];
}

/** The list to write instead of the plain one, or null when no bank role needs the exception. */
export function planBankRoleFill<S extends BankRow, D extends BankRow>(
  input: BankRoleFillInput<S, D>
): BankRoleFill<S, D> | null {
  const { keptOut, stored, candidate, offer, refusedRoles } = input;
  let rows: Array<S | D> = keptOut ? [...stored] : [...candidate];
  const roles: string[] = [];
  const added: D[] = [];
  for (const role of BANK_ROLES) {
    const held = stored.filter((r) => r.role === role);
    const good = held.filter(passes);
    const failing = held.length - good.length;
    const refused = refusedRoles.has(role);
    const troubled = failing > 0 || (refused && (good.length === 0 || !keptOut));
    // A role this document read a good name for is left to the ordinary document order.
    if (!troubled || (!keptOut && candidate.some((r) => r.role === role))) continue;

    const have = new Set(good.map(nameKey));
    const fill = offer.filter((r) => r.role === role && passes(r) && !have.has(nameKey(r)));
    // Nothing to put in its place: a kept-out read leaves the role to the advert re-read or the repair.
    if (fill.length === 0 && (keptOut || good.length === 0)) continue;

    if (keptOut) rows = rows.filter((r) => r.role !== role || passes(r));
    else rows.push(...good);
    rows.push(...fill);
    added.push(...fill);
    roles.push(role);
  }
  return roles.length > 0 ? { rows, roles, added } : null;
}
