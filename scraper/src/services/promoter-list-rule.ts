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

/**
 * `completes`: every held name is in the fuller list, and it adds names or finishes a cut one.
 * `differs`: some held name is not in it, so nothing may be replaced. `same`: nothing to gain.
 */
export function compareNameLists(held: readonly string[], fuller: readonly string[]): 'completes' | 'same' | 'differs' {
  const pool = fuller.map(tokens);
  const used = new Set<number>();
  let cut = false;
  // Exact matches first, so a short name cannot take the entry a full one needs.
  const order = [...held].map(tokens).sort((a, b) => b.length - a.length);
  for (const name of order) {
    let found = pool.findIndex((p, i) => !used.has(i) && match(name, p) === 'same');
    if (found < 0) {
      found = pool.findIndex((p, i) => !used.has(i) && match(name, p) === 'cut');
      if (found < 0) return 'differs';
      cut = true;
    }
    used.add(found);
  }
  return cut || fuller.length > held.length ? 'completes' : 'same';
}
