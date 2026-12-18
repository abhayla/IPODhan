/**
 * W12 (D50): DB permission lock, rendered as SQL. Only the gate role may write the guarded tables;
 * the app role keeps SELECT and can reach the gate role only by an explicit `SET LOCAL ROLE`
 * (membership with INHERIT FALSE), so a write path that skips the gate fails with "permission denied".
 *
 * Limit: if the app role OWNS a guarded table it can GRANT itself the privileges back, so the lock stops
 * ungated writes made by mistake, not deliberate ones. `status` prints the table owner.
 * Inside `SET LOCAL ROLE <gate>` the app loses its own rights on every other table until the transaction ends,
 * so switch role only around the guarded statements.
 *
 * This file only builds SQL text. Nothing here connects to a database; a person pastes the output.
 * The lock is applied LAST, after every door enforces and every writer to a guarded table wraps its
 * write in `SET LOCAL ROLE <gate>` (see docs/ops/write-lock.md).
 */
export const DEFAULT_APP_ROLE = 'ipodhan_app';
/** Roles are cluster-wide and prod and staging share one cluster, so the gate role is per database: `<database>_gate`. */
export const gateRoleFor = (database: string): string => `${database}_gate`;

/**
 * Tables whose every writer goes through a gated door. A table joins this list only when its last
 * ungated writer is gone; adding one earlier would break that writer the moment the lock is applied.
 */
export const GUARDED_TABLES = ['ipos', 'ipo_details'] as const;

const IDENT = /^[a-z_][a-z0-9_]{0,62}$/;
const WRITE_PRIVS = 'INSERT, UPDATE, DELETE, TRUNCATE';

export interface LockOptions {
  /** Database the paste must run in; the script aborts in any other one. */
  database: string;
  appRole?: string;
  gateRole?: string;
  tables?: readonly string[];
}

function resolve(o: LockOptions) {
  const appRole = o.appRole ?? DEFAULT_APP_ROLE;
  const gateRole = o.gateRole ?? gateRoleFor(o.database);
  const tables = o.tables ?? GUARDED_TABLES;
  for (const id of [o.database, appRole, gateRole, ...tables]) {
    if (!IDENT.test(id)) throw new Error(`unsafe SQL identifier: ${JSON.stringify(id)}`);
  }
  if (appRole === gateRole) throw new Error('app role and gate role must differ');
  if (tables.length === 0) throw new Error('no guarded tables');
  return { db: o.database, appRole, gateRole, tables, list: tables.map((t) => `public.${t}`).join(', ') };
}

const header = (db: string) => `\\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF current_database() <> '${db}' THEN
    RAISE EXCEPTION 'wrong database: expected ${db}, connected to %', current_database();
  END IF;
END $$;`;

/** Apply: needs a superuser. Refuses unless the app role holds all four write privileges now. */
export function renderApplySql(o: LockOptions): string {
  const { db, appRole, gateRole, tables, list } = resolve(o);
  const terms = tables.flatMap((t) => ['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE'].map((p) => `has_table_privilege('${appRole}', 'public.${t}', '${p}')`));
  const allHeld = terms.join('\n      AND ');
  const anyHeld = terms.join('\n      OR ');
  return `${header(db)}
DO $$ BEGIN
  IF NOT (${allHeld}) THEN
    RAISE EXCEPTION 'unexpected start state: ${appRole} does not hold ${WRITE_PRIVS} on every guarded table, so the rollback would not restore it';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${gateRole}') THEN
    RAISE EXCEPTION 'role ${gateRole} already exists; refusing to reuse it (rollback could not restore the start state)';
  END IF;
  CREATE ROLE ${gateRole} NOLOGIN NOINHERIT;
END $$;
GRANT USAGE ON SCHEMA public TO ${gateRole};
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE ${list} TO ${gateRole};
GRANT ${gateRole} TO ${appRole} WITH INHERIT FALSE, SET TRUE;
REVOKE ${WRITE_PRIVS} ON TABLE ${list} FROM ${appRole};
DO $$ BEGIN
  IF ${anyHeld} THEN
    RAISE EXCEPTION 'post-check failed: ${appRole} can still write a guarded table (PUBLIC grant, other role or ownership); nothing was changed';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_auth_members m
    JOIN pg_roles g ON g.oid = m.roleid AND g.rolname = '${gateRole}'
    JOIN pg_roles a ON a.oid = m.member AND a.rolname = '${appRole}'
    WHERE NOT m.inherit_option AND m.set_option
  ) THEN
    RAISE EXCEPTION 'post-check failed: ${appRole} is not a SET-only member of ${gateRole}';
  END IF;
END $$;
COMMIT;
`;
}

/** Rollback: puts the app role's write privileges back and removes the gate role. Safe to run twice. */
export function renderRollbackSql(o: LockOptions): string {
  const { db, appRole, gateRole, list } = resolve(o);
  return `${header(db)}
GRANT ${WRITE_PRIVS} ON TABLE ${list} TO ${appRole};
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${gateRole}') THEN
    REVOKE ${gateRole} FROM ${appRole};
    REVOKE ALL ON TABLE ${list} FROM ${gateRole};
    REVOKE USAGE ON SCHEMA public FROM ${gateRole};
    DROP ROLE ${gateRole};
  END IF;
END $$;
COMMIT;
`;
}

/** Read-only check of the lock state; prints one row per table. */
export function renderStatusSql(o: LockOptions): string {
  const { appRole, gateRole, tables } = resolve(o);
  return tables
    .map(
      (t) => `SELECT '${t}' AS tbl,
  has_table_privilege('${appRole}', 'public.${t}', 'INSERT') AS app_insert,
  has_table_privilege('${appRole}', 'public.${t}', 'UPDATE') AS app_update,
  has_table_privilege('${appRole}', 'public.${t}', 'DELETE') AS app_delete,
  has_table_privilege('${appRole}', 'public.${t}', 'SELECT') AS app_select,
  (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = 'public.${t}'::regclass) AS table_owner,
  EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${gateRole}') AS gate_role_exists;`,
    )
    .join('\n');
}
