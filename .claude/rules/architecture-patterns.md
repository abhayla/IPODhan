---
name: architecture-patterns
description: >
  IPODhan's critical architecture must-dos (schema, repositories, service layer, cache keys, slugs, scraper source priority). Code examples, the API route pattern and the troubleshooting table are in skill architecture-patterns-reference.
paths: ["web/**", "packages/shared/**", "scraper/**"]
version: "1.1.0"
---

# Architecture patterns (short rule)

Code examples, the API route pattern and the troubleshooting table (stale schema copy, 5h30m timestamp drift, `_gated/` migrations, scraper type gate): skill `architecture-patterns-reference` (loads on demand).

## CRITICAL RULES

- MUST edit schema ONLY in `packages/shared/src/db/schema.ts`, then `npm run db:generate`, review the SQL, `npm run db:migrate`. `web/lib/db/schema.ts` is a STALE legacy copy: never import or edit it; import from `@/lib/db` or `@ipodhan/shared/db/schema`.
- MUST make every repository extend `BaseRepository` (cache-aside via `getFromCache`).
- MUST have services and Server Components call repositories directly, NEVER the HTTP `apiClient` (ESLint enforces it).
- MUST build cache keys and TTLs only from `web/lib/cache/cache-keys.ts` and `packages/shared/src/cache/cache-keys.ts` (`{entity}:{operation}:{identifier}`, `CacheTTL`).
- MUST generate slugs with `generateIPOSlug()` from `@ipodhan/shared/utils/slug`.
- MUST let the field priority matrix (`scraper/src/config/field-priority-matrix.ts`) decide source conflicts (`ADMIN` > `DRHP` > `NSE` > `BSE` > `MONEYCONTROL` > `CHITTORGARH` > `API_FALLBACK`); MUST NOT write scraped data to the DB bypassing consolidation.
- MUST NOT put GMP on any public page or API (OD-172).
- MUST give every `pg.Pool` `options: '-c timezone=UTC'` and call `configureUtcTimestampParsing()` before its first query.
