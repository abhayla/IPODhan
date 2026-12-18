# W12 DB write lock (D50)

Status: BUILT, NOT APPLIED anywhere. A person applies it, last, after every door enforces.

What it does: only the per-database gate role (`<database>_gate`, e.g. `ipodhan_gate` for prod) may INSERT/UPDATE/DELETE/TRUNCATE the guarded tables (`GUARDED_TABLES` in
`packages/shared/src/write-path/db-lock.ts`, today `ipos` and `ipo_details`). `ipodhan_app` keeps SELECT and may only write by
running `SET LOCAL ROLE <gate>` inside a transaction. A write path that skips the gate fails with `permission denied`.

Render the SQL (never connects): `npx tsx scripts/db/write-lock/render.ts apply|rollback|status --db <ipodhan|ipodhan_staging>`.
Prove it on a disposable local database: `bash scripts/db/write-lock/proof-local.sh`.

## Before apply (all must be true)
1. Every door group enforces on that slot (flags in `door-enforcement.ts`), one staging cycle each, 0 wrongful refusals.
2. Every writer to a guarded table wraps its write in `SET LOCAL ROLE <gate>`. Today many do not: repositories, scraper
   scripts, admin routes and workflows all write `ipos` as `ipodhan_app`. Applying earlier breaks each of them.
3. A table joins `GUARDED_TABLES` only when its last ungated writer is gone.

## Rollback
`render.ts rollback`: re-grants the app role its write privileges and drops the gate role. Safe to run twice.

Limits: if `ipodhan_app` owns a guarded table it can GRANT itself back, so the lock stops mistakes, not deliberate writes. `SET LOCAL ROLE` lasts to the end of the transaction, so switch only around the guarded statements. Apply runs a post-check and aborts if the app role can still write.
