// Prints the W12 DB-lock SQL for a human to paste. Never connects to a database.
// Usage: npx tsx scripts/db/write-lock/render.ts <apply|rollback|status> --db <name> [--app-role X] [--gate-role Y]
import { renderApplySql, renderRollbackSql, renderStatusSql } from '../../../packages/shared/src/write-path/db-lock';

const [mode, ...rest] = process.argv.slice(2);
const arg = (flag: string) => { const i = rest.indexOf(flag); return i === -1 ? undefined : rest[i + 1]; };
const database = arg('--db');
if (!database || !['apply', 'rollback', 'status'].includes(mode ?? '')) {
  console.error('usage: render.ts <apply|rollback|status> --db <name> [--app-role X] [--gate-role Y]');
  process.exit(2);
}
const opts = { database, appRole: arg('--app-role'), gateRole: arg('--gate-role') };
process.stdout.write(mode === 'apply' ? renderApplySql(opts) : mode === 'rollback' ? renderRollbackSql(opts) : renderStatusSql(opts));
