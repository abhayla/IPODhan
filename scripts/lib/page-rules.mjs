// Kinds of wrong value already seen on a live page (row E-nightly-page-rules). Pure functions; the nightly value check
// (scripts/audit-release-values.mjs) calls them with the page text, the public API detail and the offer document
// lines. A rule says 'wrong' only when the page, the arithmetic or the document proves it, 'cannot_tell' when the
// input to judge is missing, and nothing at all when the page shows nothing it covers. Nothing here changes a value.

const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(String(v).replace(/[,₹]/g, ''));
  return Number.isFinite(n) ? n : null;
};
const ok = (shown) => ({ verdict: 'ok', shown });
const wrong = (shown, note) => ({ verdict: 'wrong', shown, note });
const unsure = (note) => ({ verdict: 'cannot_tell', note });

const docText = (doc) => doc.lines.map((l) => l.line).join('\n');
const pages = (doc) => {
  const out = new Map();
  for (const { page, line } of doc.lines) out.set(page, `${out.get(page) ?? ''}${line}\n`);
  return [...out.values()];
};
const tileValue = (text, label) => text.match(new RegExp(`(?:^|\\n)\\s*${label}\\s*\\n\\s*₹\\s*([\\d,]+(?:\\.\\d+)?)`, 'i'))?.[1] ?? null;
const cellsOf = (line) => line.split('|').map((c) => c.trim()).filter((c, i, all) => i < all.length - 1 || c !== '');

function floorPrice({ detail, text }) {
  const shown = num(text.match(/At floor \(₹\s*([\d,.]+)\)/)?.[1]);
  if (shown === null) return null;
  const min = num(detail.ipo?.priceRangeMin);
  if (min === null) return unsure('no price band to compare with');
  return shown === min ? ok(shown) : wrong(shown, `the price band starts at ₹${min}`);
}

const TABLE_LABEL = /total (income|revenue)|revenue from|profit (after|before)|\bPAT\b|EBITDA|net ?worth|earnings per|\bEPS\b|\bRoN?[WE]\b|\bROCE\b|return on|net asset value|\bNAV\b|P\/E|price.to|₹ in|in lakhs?\b|in crores?\b|in millions?\b|\(%\)|margin|non-gaap/i;
function peerNames({ detail }) {
  const names = (detail.peerCompanies ?? []).map((p) => String(p.companyName ?? '')).filter(Boolean);
  if (!names.length) return null;
  const bad = names.filter((n) => TABLE_LABEL.test(n) && !/\b(ltd|limited)\b/i.test(n));
  return bad.length ? wrong(bad.join('; '), 'a table heading is listed as a peer company') : ok(names.length);
}

function anchorAmount({ detail, text }) {
  const shown = num(text.match(/(?:^|\n)\s*Anchor Portion\s*\n\s*₹\s*([\d,.]+)\s*Cr/i)?.[1]);
  if (shown === null) return null;
  const shares = num(detail.anchorInvestor?.totalSharesOffered);
  const price = num(detail.ipo?.priceRangeMax);
  if (!shares || !price) return unsure('anchor shares or price missing');
  const expect = (shares * price) / 1e7;
  return Math.abs(shown - expect) <= expect * 0.01 ? ok(shown) : wrong(shown, `${shares} shares x ₹${price} = ₹${expect.toFixed(2)} crore`);
}

// A name cut at a line end, or one that begins with the end of the row above.
const CUT_END = /([-–&,/]|\b(and|of|the|for))$/i;
const CARRIED_START = /^(services fund\b|fund\b|limited\b|ltd\b|and\b|of\b|&|[-–)])/i;
function anchorNames({ detail }) {
  const list = detail.anchorInvestor?.investorList ?? [];
  const names = list.map((i) => String(i.name ?? '').trim()).filter(Boolean);
  if (!names.length) return null;
  const bad = names.filter((n) => CUT_END.test(n) || CARRIED_START.test(n) || n.split('(').length !== n.split(')').length);
  return bad.length ? wrong(bad.join('; '), 'an investor name is cut or carries part of another row') : ok(names.length);
}

// Only the cover pages: later pages print the face values of promoter companies, peers and earlier splits.
const FACE = /face\s+value\s*(?:of\s*)?(?:₹|`|Rs\.?|INR)?\s*(\d+(?:\.\d+)?)\s*(?:\/-)?\s*(?:\([^)]*\)\s*)?each/gi;
function faceValue({ text, docs }) {
  const shown = num(tileValue(text, 'Face value'));
  if (shown === null) return null;
  for (const doc of docs.filter((d) => d.type === 'PROSPECTUS' || d.type === 'RHP' || d.type === 'offer document')) {
    const printed = new Set([...pages(doc).slice(0, 4).join(' ').replace(/\s+/g, ' ').matchAll(FACE)].map((m) => Number(m[1])));
    if (printed.size !== 1) continue;
    const [value] = printed;
    return value === shown ? ok(shown) : wrong(shown, `the ${doc.type} cover prints ₹${value}`);
  }
  return unsure('no offer document cover states one face value');
}

function statementRow(lines, label) {
  const at = lines.findIndex((l) => /^\s*Metric \|/.test(l));
  if (at < 0) return null;
  const head = cellsOf(lines[at]).slice(1);
  const row = lines.slice(at + 1, at + 15).find((l) => l.trim().startsWith(label));
  return row ? cellsOf(row).slice(1).map((v, i) => ({ year: head[i], value: num(v) })).filter((c) => c.value !== null) : null;
}
const PRINTED = /\(?-?\d[\d,]*(?:\.\d+)?\)?/g;
const printedOn = (line) => (line.match(PRINTED) ?? []).map((t) => Math.abs(Number(t.replace(/[(),]/g, ''))));
// Our figure is crore to two decimals; the filing prints it in crore (1), million (10) or lakh (100).
const holds = (numbers, ours, factor) => numbers.some((n) => Math.abs(n - Math.abs(ours) * factor) <= 0.0051 * factor);

function cashFlow({ text, docs }) {
  const lines = text.split('\n');
  const cash = statementRow(lines, 'Operating cash flow');
  if (!cash?.length) return null;
  const revenue = statementRow(lines, 'Revenue from operations') ?? [];
  for (const doc of docs) {
    const cashLines = doc.lines.map((l) => l.line).filter((l) => /(cash.*operating activit|operating activit.*cash)/i.test(l)).map(printedOn);
    if (!revenue.length || !cashLines.some((n) => n.length >= cash.length)) continue;
    const revenueNumbers = doc.lines.map((l) => l.line).filter((l) => /revenue from operations|total (income|revenue)/i.test(l)).flatMap(printedOn);
    const factors = [1, 10, 100].filter((f) => revenue.every((r) => holds(revenueNumbers, r.value, f)));
    if (factors.length !== 1) continue;
    const all = cashLines.flat();
    const missing = cash.filter((c) => !holds(all, c.value, factors[0]));
    if (!missing.length) return ok(cash.map((c) => c.value).join(', '));
    const shown = missing.map((c) => `${c.year} ${c.value}`).join(', ');
    const otherUnit = missing.every((c) => [1, 10, 100].some((f) => f !== factors[0] && holds(all, c.value, f)));
    return wrong(shown, otherUnit ? `printed only in another unit than the revenue row (${doc.type})` : `not on any operating cash flow line of the ${doc.type}`);
  }
  return unsure('no offer document prints revenue and operating cash flow lines to compare with');
}

const TITLE = /\b(company secretary|compliance officer|managing director|whole[- ]time director|chief [a-z]+ officer|director|manager|officer|secretary|CFO|CEO)\b/i;
function officerName({ detail }) {
  const name = detail.ipoDetails?.complianceOfficer;
  if (!name) return null;
  return TITLE.test(name) ? wrong(name, 'the name holds a job title') : ok(name);
}

const MONTH = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
function rhpDate({ detail, docs }) {
  const filed = (detail.documents ?? []).find((d) => d.type === 'RHP' && d.isActive && d.filingDate)?.filingDate?.slice(0, 10);
  if (!filed) return null;
  for (const doc of docs.filter((d) => d.type === 'RHP')) {
    for (const page of pages(doc)) {
      // The cover only: the body quotes the dates of SEBI circulars.
      if (!/red herring prospectus/i.test(page) || /draft red herring/i.test(page) || !/section 32/i.test(page)) continue;
      // On its own line: a sentence that says 'dated ...' is about some other paper.
      const m = page.match(/^\s*dated\s*:?\s*([A-Z][a-z]+)\s+(\d{1,2}),?\s+(20\d\d)\s*$/im);
      const month = m ? MONTH.indexOf(m[1].toLowerCase()) + 1 : 0;
      if (!month) continue;
      const cover = `${m[3]}-${String(month).padStart(2, '0')}-${m[2].padStart(2, '0')}`;
      return cover === filed ? ok(filed) : wrong(filed, `the RHP cover is dated ${cover}`);
    }
  }
  return unsure('no dated RHP cover read');
}

function navAfterBonus({ text, docs }) {
  const shown = num(text.match(/(?:^|\n)\s*(?:Net asset value per share|NAV)\b[^\n|]{0,60}(?:\||\n)\s*₹?\s*(\d[\d,]*\.?\d*)/i)?.[1]);
  if (shown === null) return null;
  let bonus = false;
  for (const doc of docs) {
    const ratio = docText(doc).match(/bonus[^.]{0,120}?ratio of\s*(\d+)\s*:\s*(\d+)/i);
    if (!ratio) continue;
    bonus = true;
    const factor = (Number(ratio[1]) + Number(ratio[2])) / Number(ratio[2]);
    const numbers = doc.lines.map((l) => l.line).filter((l) => /net asset value|\bNAV\b/i.test(l)).flatMap(printedOn);
    const near = (v) => numbers.some((n) => Math.abs(n - v) <= 0.011);
    if (near(shown)) return ok(shown);
    if (near(shown / factor)) return wrong(shown, `the ${doc.type} prints ${(shown / factor).toFixed(2)} after its ${ratio[1]}:${ratio[2]} bonus`);
  }
  return bonus ? unsure('the figure is on no net asset value line') : null;
}

const firmKey = (s) => s.toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/\bprivate\b/g, 'pvt').replace(/\blimited\b/g, 'ltd').replace(/[^a-z0-9]+/g, ' ').trim();
function distance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= b.length; j += 1) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length];
}
function nearSpelling(key, words) {
  const size = key.split(' ').length;
  for (let i = 0; i + size <= words.length; i += 1) {
    if (words[i][0] !== key[0]) continue;
    const window = words.slice(i, i + size).join(' ');
    if (window !== key && Math.abs(window.length - key.length) <= 2 && distance(window, key) <= 2) return window;
  }
  return null;
}
const list = (v) => (Array.isArray(v) ? v : v ? [v] : []);
function firmNames({ detail, docs }) {
  const names = [...list(detail.ipo?.leadManagers), ...list(detail.ipo?.registrar), ...list(detail.ipoDetails?.sponsorBanks)].map(String).filter(Boolean);
  if (!names.length) return null;
  const joined = names.filter((n) => (n.replace(/\([^)]*\)/g, ' ').match(/\b(limited|ltd)\b/gi) ?? []).length > 1);
  if (joined.length) return wrong(joined.join('; '), 'two firm names are joined');
  const words = firmKey(docs.map(docText).join('\n')).split(' ');
  const all = ` ${words.join(' ')} `;
  const absent = names.filter((n) => !all.includes(` ${firmKey(n)} `));
  if (!absent.length) return ok(names.length);
  // A short name has too many neighbours to call a misspelling.
  const misspelt = absent.map((n) => ({ n, near: firmKey(n).length >= 12 ? nearSpelling(firmKey(n), words) : null })).filter((m) => m.near);
  if (misspelt.length) return wrong(misspelt.map((m) => m.n).join('; '), `misspelt: the offer document prints "${misspelt.map((m) => m.near).join('", "')}"`);
  return unsure(`not found in the offer document: ${absent.join('; ')}`);
}

function marketCap({ text }) {
  const cap = num(tileValue(text, 'Market cap'));
  const size = num(tileValue(text, 'Issue size'));
  if (cap === null || size === null) return null;
  return cap >= size ? ok(cap) : wrong(cap, `smaller than the issue itself (₹${size} crore)`);
}

const lastDigits = (s) => String(s).replace(/\D/g, '').slice(-8);
const PHONE = /(?:\+?91[\s\-–]*)?\(?0?\d{2,4}\)?[\s\-–]*\d{3,4}[\s\-–]*\d{3,4}/g;
function registrarContact({ text, docs }) {
  const block = text.match(/## Registrar contact\s*\n([^\n]+)\n([\s\S]{0,200}?)(?=\n## |As on|$)/);
  if (!block) return null;
  const [, name, contact] = block;
  const phones = (contact.match(/Phone:\s*([^\n]+)/i)?.[1].match(PHONE) ?? []).map(lastDigits);
  const email = contact.match(/Email:\s*(\S+@\S+)/i)?.[1].toLowerCase() ?? null;
  if (!phones.length && !email) return null;
  const head = firmKey(name).split(' ').slice(0, 2).join(' ');
  const printed = new Set();
  const emails = new Set();
  for (const doc of docs) {
    doc.lines.forEach((l, i) => {
      if (!firmKey(l.line).includes(head)) return;
      const near = doc.lines.slice(i, i + 9).map((x) => x.line).join('\n');
      for (const tel of near.matchAll(/\b(?:tel|telephone|phone)\b[^\n]*/gi)) (tel[0].match(PHONE) ?? []).forEach((p) => printed.add(lastDigits(p)));
      (near.match(/[\w.+-]+@[\w-]+\.[\w.]+/g) ?? []).forEach((e) => emails.add(e.toLowerCase().replace(/\.$/, '')));
    });
  }
  const shown = [...contact.matchAll(/(Phone|Email):\s*([^\n]+)/gi)].map((m) => m[2].trim()).join(', ');
  if (phones.some((p) => printed.has(p)) || (email && emails.has(email))) return ok(shown);
  if (phones.length && printed.size) return wrong(shown, 'the offer document prints another number for the registrar');
  return unsure('the offer document prints no registrar contact to compare with');
}

function partYear({ text, today }) {
  const heads = text.split('\n').filter((l) => /^\s*Metric \|/.test(l)).flatMap((l) => cellsOf(l).slice(1));
  if (!heads.length) return null;
  const lastFull = Number(today.slice(0, 4)) - (today.slice(5, 7) >= '04' ? 0 : 1);
  const bad = heads.filter((h) => {
    if (/\d+\s*M\b|months/i.test(h)) return false;
    const fy = h.match(/^FY\s*(\d{2}|\d{4})$/i)?.[1];
    return fy ? (fy.length === 2 ? 2000 + Number(fy) : Number(fy)) > lastFull : true;
  });
  return bad.length ? wrong(bad.join('; '), 'a column that is not a finished full year does not say its months') : ok(heads.length);
}

export const RULES = { floorPrice, peerNames, anchorAmount, anchorNames, faceValue, cashFlow, officerName, rhpDate, navAfterBonus, firmNames, marketCap, registrarContact, partYear };

/**
 * [{ rule, verdict: 'ok'|'wrong'|'cannot_tell'|'failed', shown?, note? }] for one IPO page. A rule that throws is
 * 'failed', never a pass: the value check and the release gate run this inside their own run and must finish.
 */
export function pageRules({ detail, text = '', docs = [], today }) {
  return Object.entries(RULES).flatMap(([rule, check]) => {
    try {
      const found = check({ detail, text, docs, today });
      return found ? [{ rule, ...found }] : [];
    } catch (error) {
      return [{ rule, verdict: 'failed', note: `rule failed to run: ${error.message}` }];
    }
  });
}
