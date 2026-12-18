import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { GUARDED_TABLES, renderApplySql, renderRollbackSql, renderStatusSql } from './db-lock';

const opts = { database: 'ipodhan_staging' };

describe('db lock SQL', () => {
  it('apply aborts in the wrong database, checks the start state, and lists every guarded table', () => {
    const sql = renderApplySql(opts);
    expect(sql).toContain("current_database() <> 'ipodhan_staging'");
    expect(sql).toContain('unexpected start state');
    for (const t of GUARDED_TABLES) {
      expect(sql).toContain(`public.${t}`);
      expect(sql).toContain(`has_table_privilege('ipodhan_app', 'public.${t}', 'TRUNCATE')`);
    }
    expect(sql).toContain('WITH INHERIT FALSE, SET TRUE');
    expect(sql).toContain('CREATE ROLE ipodhan_staging_gate NOLOGIN NOINHERIT');
    expect(sql.indexOf('BEGIN;')).toBeLessThan(sql.indexOf('COMMIT;'));
  });

  it('rollback restores the app privileges and drops the gate role', () => {
    const sql = renderRollbackSql(opts);
    expect(sql).toContain('GRANT INSERT, UPDATE, DELETE, TRUNCATE ON TABLE');
    expect(sql).toContain('DROP ROLE ipodhan_staging_gate');
    expect(sql).toContain("current_database() <> 'ipodhan_staging'");
  });

  it('gate role is per database and apply checks the result before COMMIT', () => {
    expect(renderApplySql({ database: 'ipodhan' })).toContain('CREATE ROLE ipodhan_gate NOLOGIN');
    const sql = renderApplySql(opts);
    expect(sql).toContain('post-check failed');
    expect(sql.indexOf('post-check failed')).toBeLessThan(sql.indexOf('COMMIT;'));
    expect(sql).toContain('NOT m.inherit_option AND m.set_option');
    expect(sql).toContain('refusing to reuse it');
  });

  it('refuses unsafe identifiers and equal roles', () => {
    expect(() => renderApplySql({ database: "x'; DROP TABLE ipos;--" })).toThrow(/unsafe/);
    expect(() => renderApplySql({ ...opts, tables: ['ipos; --'] })).toThrow(/unsafe/);
    expect(() => renderApplySql({ ...opts, appRole: 'a', gateRole: 'a' })).toThrow(/differ/);
    expect(() => renderApplySql({ ...opts, tables: [] })).toThrow(/no guarded/);
  });

  it('status prints one query per table', () => {
    expect(renderStatusSql(opts).match(/SELECT '/g)).toHaveLength(GUARDED_TABLES.length);
  });

  it('every guarded table exists in the schema', () => {
    const schema = readFileSync(resolve(__dirname, '../db/schema.ts'), 'utf8');
    const tables = new Set([...schema.matchAll(/=\s*pgTable\(\s*'([a-z_0-9]+)'/g)].map((m) => m[1]));
    for (const t of GUARDED_TABLES) expect(tables.has(t)).toBe(true);
  });
});
