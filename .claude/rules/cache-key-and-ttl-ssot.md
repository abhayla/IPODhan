---
name: cache-key-and-ttl-ssot
description: >
  Redis cache keys, invalidation patterns, and TTLs come ONLY from the centralized
  cache-keys SSOT modules — never inline string keys or magic-number TTLs. A page's
  ISR revalidate window MUST equal its backing data-layer Redis TTL.
paths:
  - "web/lib/**"
  - "web/app/api/**"
  - "web/app/**/page.tsx"
  - "packages/shared/src/**"
version: "1.0.0"
synthesized: true
private: false
---

# Cache Keys & TTLs Are SSOT — Never Inline

Short rule (must-do lines). Full text, examples and rationale: skill `cache-key-and-ttl-ssot-reference` (loads on demand).

## CRITICAL RULES

- MUST generate every cache key via a `cache-keys.ts` generator (`web/lib/cache/cache-keys.ts` or `packages/shared/src/cache/cache-keys.ts`); MUST NOT inline key strings.
- MUST hash filter/query-object keys with `crypto.createHash('md5')` (as `getIPOListKey`/`getIPOSearchKey` do).
- MUST add/extend a paired `get<Entity>InvalidationKeys()` whenever you add a key generator, so writes can purge it via `safeDelPattern`.
- MUST source every TTL from the `CacheTTL` map in `cache-keys.ts`; MUST NOT hard-code a TTL number or add another inline `CACHE_TTL`.
- A list page's `export const revalidate = N` MUST equal its backing data-layer Redis TTL; changing one side requires changing the other.
- `force-dynamic` / `revalidate = 0` is reserved for genuinely non-cacheable routes (metrics, health-detailed, prospectus/reviews APIs).
