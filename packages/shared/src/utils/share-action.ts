/**
 * Bonus issues, splits, consolidations and capital reductions from the exchanges' own corporate action data. After one, the share price is
 * on another share basis than the issue price, so the two are never compared (row E-price-bonus-split).
 */

/** The exchange's wording as a line a reader understands; null for anything that leaves the share count alone. */
export function describeShareAction(purpose: string): string | null {
  const text = purpose.replace(/\s+/g, ' ').trim();
  // A bonus paid in preference shares or debentures leaves the equity share count as it was.
  if (/bonus/i.test(text)) {
    if (/ncrps|preference|debenture|\bncd\b/i.test(text)) return null;
    const ratio = /(\d+)\s*:\s*(\d+)/.exec(text);
    return ratio ? `Bonus issue ${ratio[1]}:${ratio[2]}` : 'Bonus issue';
  }
  // NSE writes "FVSPLT FRM RS 10 TO RE 1", BSE "Stock  Split From Rs.10/- to Rs.2/-".
  const split = /spli?t|sub-?division/i.test(text);
  if (split || /consolidation/i.test(text)) {
    const kind = split ? 'Share split' : 'Share consolidation';
    const faces = /(?:rs|re)\.? ?([\d.]+)(?:\/-)? to (?:(?:rs|re)\.? ?)?([\d.]+)/i.exec(text);
    return faces ? `${kind} (face value ₹${Number(faces[1])} to ₹${Number(faces[2])})` : kind;
  }
  if (/reduction of (share )?capital|capital reduction/i.test(text)) return 'Capital reduction';
  return null;
}

/** The order the kinds are named in when more than one falls on the same day. */
const KINDS = ['bonus issue', 'share split', 'share consolidation', 'capital reduction'];
const JOIN = ' and ';

/** One line for every change on one ex-date: each kind once, the later wording unless it says less. */
export function mergeShareActionNotes(notes: ReadonlyArray<string | null | undefined>): string {
  const byKind = new Map<string, string>();
  for (const part of notes.flatMap((n) => (n ? n.split(JOIN) : []))) {
    const lower = part.toLowerCase();
    const kind = KINDS.find((k) => lower.startsWith(k)) ?? lower;
    const held = byKind.get(kind);
    if (!held || lower.length >= held.length) byKind.set(kind, lower);
  }
  const parts = [...byKind.keys()].sort((a, b) => KINDS.indexOf(a) - KINDS.indexOf(b)).map((k) => byKind.get(k)!);
  const line = parts.join(JOIN);
  return line.charAt(0).toUpperCase() + line.slice(1);
}

/** True once the ex-date has come: from that day the price is on the new share basis. */
export function shareActionInForce(exDate: string | null | undefined, today: string): boolean {
  return !!exDate && exDate <= today;
}
