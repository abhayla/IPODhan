---
name: architecture-patterns-reference
description: Full architecture patterns with code examples (schema, repositories, service layer, cache keys, slugs, scraper source priority), the API route pattern and the common-troubleshooting table. Use when writing a repository, service, API route or cache key, changing schema, debugging a schema, timestamp or type error, or touching scraper source priority.
---

# Architecture patterns reference (full text of .claude/rules/architecture-patterns.md, moved verbatim 18 Dec 2026)

The short must-do rule stays in `.claude/rules/architecture-patterns.md`; below is the full original text.

# Architecture patterns and troubleshooting

<!-- Moved verbatim from CLAUDE.md (E-claude-md-size, 16 Dec 2026) so it loads on demand instead of on every turn. -->

## Critical Architecture Patterns

### 1. Database Schema

All schema in `packages/shared/src/db/schema.ts`. Re-exported via `web/lib/db/index.ts`.

```typescript
// ✅ Correct imports
import { ipos, ipoStatusEnum } from '@/lib/db';
import * as schema from '@ipodhan/shared/db/schema';

// ❌ Wrong - web/lib/db/schema.ts is a STALE legacy duplicate. Never import or edit it.
import { ipos } from '@/lib/db/schema';
```

**Schema Changes:** Edit schema.ts → `npm run db:generate` → Review SQL → `npm run db:migrate`

### 2. Repository Pattern

All repositories extend `BaseRepository` for cache-aside pattern:

```typescript
export class IPORepository extends BaseRepository {
  constructor(
    protected db: NodePgDatabase<typeof schema>,  // schema from @ipodhan/shared/db/schema
    protected redis: Redis
  ) {
    super(db, redis);
  }

  async findBySlug(slug: string) {
    return this.getFromCache(getIPOBySlugKey(slug), async () => {
      // DB query
    }, CacheTTL.IPO_DETAIL);
  }
}
```

### 3. Service Layer (CRITICAL)

**Services and Server Components MUST use repositories directly:**

```typescript
// ✅ CORRECT
import { db } from '@/lib/db/index';
import { getRedisClient } from '@/lib/cache/redis-client';
import { IPORepository } from '@/lib/repositories/ipo-repository';

export async function getData() {
  const redis = getRedisClient();
  const repo = new IPORepository(db, redis);
  return repo.findAll({ segment: ['MAINBOARD'] });
}

// ❌ WRONG - Never use API client in services/Server Components
import { apiClient } from '@/lib/api-client';
```

ESLint enforces this rule automatically.

### 4. Cache Keys

Defined in `web/lib/cache/cache-keys.ts` (pattern: `{entity}:{operation}:{identifier}`):
```typescript
export const CacheTTL = {
  IPO_DETAIL: 900,          // 15 min
  IPO_LIST: 900,            // 15 min
  IPO_LISTINGS: 300,        // 5 min - matches page ISR revalidation
  SUBSCRIPTION_LATEST: 300, // 5 min
  REFERENCE: 604800,        // 7 days (registrars, holidays, sectors)
  // ...see cache-keys.ts for the full list
};
```

### 5. Slug Generation

```typescript
import { generateIPOSlug } from '@ipodhan/shared/utils/slug';
const slug = generateIPOSlug('XYZ Corporation Ltd'); // 'xyz-corporation-ltd'
```

### 6. Scraper Multi-Source Priority

The scraper runs three sources today (NSE, BSE, Chittorgarh); InvestorGain GMP is retired from public output by OD-172 (SEBI advisory), and GMP must never reappear on a public page or API; Moneycontrol and API_FALLBACK still exist as matrix labels and old orchestrator files but are not runnable. When sources conflict, the **field priority matrix** (`scraper/src/config/field-priority-matrix.ts`) decides per-field which source wins:

- Source priority order: `ADMIN` (manual override, always wins) > `DRHP` > `NSE` > `BSE` > `MONEYCONTROL` > `CHITTORGARH` > `API_FALLBACK` (`INVESTORGAIN_GMP` is retired by OD-172; the label stays only for historical rows)
- Each field can specify normalization (currency/date/company_name), confidence thresholds, and time-based rules (newest wins for real-time data like subscription)
- Each source has an **orchestrator** in `scraper/src/scrapers/` (prefer `*-v2.ts` versions); feature flags in `scraper/src/config/feature-flags.ts`
- Never write scraped data directly to the DB bypassing the consolidation/priority logic

---

## API Route Pattern

```typescript
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getRedisClient } from '@/lib/cache/redis-client';

export async function GET(request: NextRequest) {
  try {
    const redis = getRedisClient();
    const repo = new ResourceRepository(db, redis);
    return NextResponse.json({ success: true, data: await repo.findAll() });
  } catch (error) {
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
```

## Common Troubleshooting

| Error | Solution |
|-------|----------|
| `Can't resolve './schema'` | Use `@/lib/db` not `@/lib/db/schema` (the latter is a stale legacy copy) |
| Schema change has no effect | You edited `web/lib/db/schema.ts` (legacy duplicate) instead of `packages/shared/src/db/schema.ts` |
| `NodePgDatabase type error` | Import schema from `@ipodhan/shared/db/schema` |
| Zod version conflicts | Pinned to `^4.1.11` in root package.json overrides |
| Redis down | App auto-falls back to database |
| Tests failing | Run `npm run db:migrate`, check DB connection |
| A migration in `_gated/` "won't apply" | By design — `web/drizzle/migrations/_gated/` is destructive DDL kept OUT of `meta/_journal.json`. Apply manually after owner sign-off; adding it to the journal drops production columns. `_repair/` holds idempotent non-destructive fixes. |
| Timestamps off by 5h30m | A `new Pool(...)` missing `options: '-c timezone=UTC'`, or `configureUtcTimestampParsing()` not called before the first query. Every pool (web, scraper, scripts) needs both. |
| Scraper change committed but broken | Pre-commit type-checks `web/**` ONLY (`tsc --noEmit`); `scraper/` has `strict: false` and no commit-time type gate. Verify scraper changes by running its tests, not by trusting the commit. |
