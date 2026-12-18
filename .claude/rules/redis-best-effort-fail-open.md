---
name: redis-best-effort-fail-open
description: >
  Redis is best-effort across the IPODhan monorepo: every cache read and lock
  acquisition degrades to the source-of-truth on Redis error/outage and MUST NEVER
  throw into or block a user request or a scrape. Cache writes are non-blocking.
paths:
  - "web/lib/**"
  - "web/app/api/**"
  - "packages/shared/src/**"
version: "1.0.0"
synthesized: true
private: false
---

# Redis Is Best-Effort — Fail Open, Never Block

Short rule (must-do lines). Full text, examples and rationale: skill `redis-best-effort-fail-open-reference` (loads on demand).

## CRITICAL RULES

- MUST NEVER let a Redis outage, timeout, or cache error fail, hang, or 500 a user
  request or a scrape — always fall through to the source of truth.
- Cache READS and LOCK acquisitions MUST fail open (degrade to DB / continue), never throw to the caller.
- Cache WRITES MUST be non-blocking (fire-and-forget `.catch()`), never awaited into the response/scrape path.
- New web services MUST use the fail-open `getCachedOrFetch` model; MUST NOT use the re-throwing `cacheAside` from `web/lib/cache/cache-aside.ts`.
- Redis ops in `packages/shared` repositories MUST stay inside the 2000ms `Promise.race` timeout wrapper of `BaseRepository`.
- Cache invalidation failures MUST log-and-continue (`deleteCache`/`deleteCachePattern`), never break the underlying write.
