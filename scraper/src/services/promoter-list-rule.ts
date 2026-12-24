/**
 * OD-300: when a fuller promoter list may stand in for a shorter one. Pure; shared by the Chittorgarh fill and the
 * filing writer, so a document re-read does not put the cut list back.
 */
const tokens = (name: string): string[] =>
  name
    .toLowerCase()
    .replace(/\bm\/s\.?/g, ' ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t && !['mr', 'mrs', 'ms', 'dr', 'shri', 'smt'].includes(t))
    .map((t) => (t === 'ltd' ? 'limited' : t === 'pvt' ? 'private' : t));

type Match = 'same' | 'cut' | null;

function match(held: string[], full: string[]): Match {
  if (held.length === 0 || held.length > full.length) return null;
  if (held.join(' ') === full.join(' ')) return 'same';
  if (held.every((t, i) => full[i] === t)) return 'cut';
  // A middle name one side leaves out: same first and last word, the rest in order.
  if (held.length < 2 || held[0] !== full[0] || held[held.length - 1] !== full[full.length - 1]) return null;
  let at = 0;
  for (const t of full) if (t === held[at]) at++;
  return at === held.length ? 'same' : null;
}

/** For each held name, the position of its own entry in the fuller list, or null when the list does not hold it. */
export function matchEachName(held: readonly string[], fuller: readonly string[]): Array<{ at: number; cut: boolean } | null> {
  const pool = fuller.map(tokens);
  const used = new Set<number>();
  const out = new Array<{ at: number; cut: boolean } | null>(held.length).fill(null);
  // Longest first, so a short name cannot take the entry a full one needs.
  const order = held.map((name, i) => ({ t: tokens(name), i })).sort((a, b) => b.t.length - a.t.length);
  for (const { t, i } of order) {
    let at = pool.findIndex((p, j) => !used.has(j) && match(t, p) === 'same');
    const cut = at < 0;
    if (cut) at = pool.findIndex((p, j) => !used.has(j) && match(t, p) === 'cut');
    if (at < 0) continue;
    used.add(at);
    out[i] = { at, cut };
  }
  return out;
}

/** As above, but only when every held name is in the fuller list. */
export function matchNames(held: readonly string[], fuller: readonly string[]): Array<{ at: number; cut: boolean }> | null {
  const found = matchEachName(held, fuller);
  return found.every((f) => f !== null) ? (found as Array<{ at: number; cut: boolean }>) : null;
}

/**
 * `completes`: every held name is in the fuller list, and it adds names or finishes a cut one.
 * `differs`: some held name is not in it, so nothing may be replaced. `same`: nothing to gain.
 */
export function compareNameLists(held: readonly string[], fuller: readonly string[]): 'completes' | 'same' | 'differs' {
  const found = matchNames(held, fuller);
  if (!found) return 'differs';
  return found.some((f) => f.cut) || fuller.length > held.length ? 'completes' : 'same';
}
