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

## Admin-lock guard (OD-354)

A second, separate protection. The W12 lock above decides WHO may write a table; this decides which locked VALUES may not change. Trigger `admin_lock_guard` on the nine admin-editable tables, installed by the Drizzle migration, so it needs no paste. If the migrating role lacks TRIGGER rights the migration skips the triggers with a warning; the nightly check `d_lock_guard_installed` reports it, and `SELECT install_admin_lock_guard();` installs them after the grant.

- Mode is one row in `lock_guard_settings`. It starts as `log`: each attempt is recorded and the write goes through.
- Read the attempts: `SELECT created_at, table_name, field_name, old_value, new_value, program, statement FROM locked_write_attempts ORDER BY id DESC LIMIT 50;`
- Enforce (keeps the stored value, the rest of the save still happens): `UPDATE lock_guard_settings SET mode = 'enforce', updated_at = now();` On production this is Abhay's decision (D50). Roll back with `mode = 'log'`.
- The admin save calls `markAdminTransaction(tx)`. A new admin write path must call it too.
- Under W12 it still works: the function is SECURITY DEFINER.
- Not covered: a writer that deletes and re-inserts a row, and whole-list holds (promoters, anchor investors, intermediaries, financial statements, risk factors, the peer list). Those keep their in-code hold checks.
- At install the migration lists locked fields that already differ from the admin's last saved value, as `mode = 'drift'` rows (old = admin's, new = stored); `SELECT admin_lock_drift();` runs it again. Whole-list holds are not compared.
- In `enforce` the writer is not told: its provenance rows may say it wrote a value the row kept. Read the log before switching.
