/**
 * The one rule for a sponsor / escrow / public-issue bank name, shared by the live write (bank-name-shape.ts), the repair
 * (scripts/repair-bank-names.ts) and the nightly floor (scripts/lib/detection-floor-checks.mjs). Plain .mjs so the floor,
 * which runs without a TypeScript loader, imports the same code. Each test returns null or the reason, in words.
 */
import { readFileSync } from 'node:fs';

export const BANK_ROLES = new Set(['SPONSOR_BANK', 'ESCROW_BANK', 'PUBLIC_ISSUE_BANK']);

const judged = (role, name) => Boolean(role) && BANK_ROLES.has(role) && typeof name === 'string';

/** A31b: a label or a separator glyph inside the name, so a bank list was joined. */
export function bankNameShapeViolation(role, name) {
  if (!judged(role, name)) return null;
  if (name.includes(':')) return `${role} name holds a ":" so it carries another role's label`;
  if (/[^\p{L}\p{N}\s&(),'./-]/u.test(name)) return `${role} name holds a separator or symbol character, so a bank list was joined`;
  return null;
}

// A31d: garbles that carry no odd symbol. Real sponsor / escrow / public-issue banks have no digit in their name and no
// stray bracket, and the advertisement text next to the bank (price per unit, role labels) is not part of the name.
const NEIGHBOUR_TEXT = /\b(per\s+(unit|share|equity)|price\s+band|face\s+value|sponsor\s+banks?|escrow|refund\s+bank|public\s+(issue|offer))\b/i;

export function bankNameGarbleViolation(role, name) {
  if (!judged(role, name)) return null;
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

// E-c21: a scan misread ("ICICE Bank", "Axs Bank Limifed", "HDFC Bank Limited andAxis Bank Limited") carries no odd
// symbol or digit, so no shape test can see it. Only a bank on SEBI's registers passes; a name is never corrected.
let registeredKeys;

/** The part of a bank name that identifies it: case, punctuation, "The" and the legal suffix do not. */
function bankKey(name) {
  return name
    .toLowerCase()
    .replace(/\((?:formerly[^)]*|sfb)\)/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/\bco[\s-]*op(?:erative)?\b/g, 'coop')
    .replace(/[.,'’]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^the /, '')
    .replace(/(?: (?:limited|ltd|plc|ag|n a|national association))+$/, '');
}

function registered() {
  if (!registeredKeys) {
    const lists = JSON.parse(readFileSync(new URL('./registered-issue-banks.json', import.meta.url), 'utf8'));
    registeredKeys = new Set([lists.bankersToAnIssue, lists.upiIssuerBanks, lists.printedForms].flatMap((l) => l.names.map(bankKey)));
  }
  return registeredKeys;
}

// A capital after a small letter inside a word is a misread ("AxiS"); these registered names print one.
const PRINTED_WITH_INNER_CAPITAL = /IndusInd|HongKong/g;

export function bankNameRegisterViolation(role, name) {
  if (!judged(role, name)) return null;
  if (/\p{Ll}\p{Lu}/u.test(name.replace(PRINTED_WITH_INNER_CAPITAL, ''))) return `${role} name has a capital inside a word, so it was misread`;
  if (!registered().has(bankKey(name))) return `${role} name is not a bank on SEBI's register, so it is a misread, a joined name or not a bank`;
  return null;
}

/** Everything the live write refuses, and therefore everything the repair removes. */
export function bankNameWriteViolation(role, name) {
  return bankNameShapeViolation(role, name) ?? bankNameGarbleViolation(role, name) ?? bankNameRegisterViolation(role, name);
}
