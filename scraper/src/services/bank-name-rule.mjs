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

// E-c21: letters only, so a run-together print ("AxisBankLimited") still names its bank.
const squash = (name) => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
let registeredSpellings;

function spellingOf(half) {
  if (!registeredSpellings) {
    const lists = JSON.parse(readFileSync(new URL('./registered-issue-banks.json', import.meta.url), 'utf8'));
    registeredSpellings = new Map();
    // SEBI's bankers list last: it is in capitals.
    for (const n of [lists.printedForms, lists.upiIssuerBanks, lists.bankersToAnIssue].flatMap((l) => l.names)) {
      const key = squash(bankKey(n));
      if (!registeredSpellings.has(key)) registeredSpellings.set(key, n.replace(/\s*\((?:formerly[^)]*)\)/i, '').replace(/\s+(limited|ltd\.?)$/i, '').trim());
    }
  }
  const limited = /(limited|ltd\.?)$/i.test(half);
  const found = registeredSpellings.get(squash(half).replace(/(limited|ltd)$/, ''));
  return found ? `${found}${limited ? ' Limited' : ''}` : null;
}

/** One half of a joined name: kept as printed when the write would accept it, else the register's spelling of it. */
function bankHalf(role, half) {
  if (!bankNameWriteViolation(role, half)) return half;
  const spelled = spellingOf(half);
  return spelled && !bankNameWriteViolation(role, spelled) ? spelled : null;
}

// Only after a legal suffix, so "Punjab and Sind Bank" is never cut. "land" is how a scan reads "and".
const JOIN_AFTER_SUFFIX = /(limited|ltd\.?)\s*(?:l?and|&|,)\s*(?=\p{L})/giu;

/** A refused name that is exactly two registered banks, or null. Never a guess: one unknown half refuses the whole. */
export function splitJoinedBankName(role, name) {
  if (!judged(role, name) || !bankNameWriteViolation(role, name)) return null;
  const splits = [];
  for (const m of name.matchAll(JOIN_AFTER_SUFFIX)) {
    const left = bankHalf(role, name.slice(0, m.index + m[1].length).trim());
    const right = bankHalf(role, name.slice(m.index + m[0].length).trim());
    if (left && right && bankKey(left) !== bankKey(right)) splits.push([left, right]);
  }
  return splits.length === 1 ? splits[0] : null;
}

/** The names a source's one bank entry stands for: the two banks of a joined name, else the entry as printed. */
export const bankNamesIn = (role, name) => splitJoinedBankName(role, name) ?? [name];
