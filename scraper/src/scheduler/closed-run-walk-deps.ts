/**
 * E-closed-walk-cost: the closed-IPO job walks up to ten IPOs in one process. The walk's fetchers hold
 * per-cycle memo state (the NSE, BSE and Chittorgarh boards, ruling 33: a whole-source fetch at most once
 * per cycle), so the deps must be built ONCE per job run and the same object handed to every IPO's walk.
 * Building them per IPO re-fetched every board ten times a night (prod 15 Dec 2026: about 7 minutes per IPO).
 */
export function createRunScopedWalkDeps<T>(build: () => T): () => T {
  let built: { value: T } | null = null;
  return () => {
    if (!built) built = { value: build() };
    return built.value;
  };
}
