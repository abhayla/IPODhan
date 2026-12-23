/**
 * E-registrar-id-unknown-name: every writer of `ipos.registrar` goes through `update()` or the admin write, so the
 * link the page's registrar card reads is kept there. A new name the table does not know must not leave the old
 * registrar on the page.
 */
import { describe, expect, it, vi } from 'vitest';
import { registrars } from '../db/schema';
import fixture from '../utils/registrars.prod-2026-12-23.fixture';
import { IPORepository } from './ipo-repository';

const hold = vi.hoisted(() => ({ dropped: [] as string[], protectedFields: new Set<string>() }));
vi.mock('../services/field-hold', async (original) => ({
  ...(await original<typeof import('../services/field-hold')>()),
  filterPatchUnderHold: vi.fn(async (_tx: unknown, _id: string, _table: string, patch: Record<string, unknown>) => ({
    patch: Object.fromEntries(Object.entries(patch).filter(([k]) => !hold.dropped.includes(k))),
    dropped: hold.dropped.filter((k) => k in patch),
    hold: { protectedFields: hold.protectedFields },
  })),
}));

const idOf = (shortName: string) => fixture.registrars.find((r) => r.shortName === shortName)!.id;
const STORED = 'Link Intime India Private Limited';

function fakeDb() {
  const writes: Record<string, unknown>[] = [];
  const tx = {
    select: () => ({
      from: (table: unknown) => {
        const rows = table === registrars ? fixture.registrars : [{ registrar: STORED, slug: 'lohia-corp-ltd' }];
        const chain = Object.assign(Promise.resolve(rows), { where: () => chain, limit: () => chain });
        return chain;
      },
    }),
    update: () => ({
      set: (patch: Record<string, unknown>) => {
        writes.push(patch);
        const done = Object.assign(Promise.resolve(), { returning: async () => [{ slug: 'lohia-corp-ltd', ...patch }] });
        return { where: () => done };
      },
    }),
  };
  const db = { ...tx, rollback: () => undefined, transaction: async (fn: (t: unknown) => unknown) => fn(tx) };
  const redis = { get: async () => null, setex: async () => 'OK', del: async () => 0, keys: async () => [] };
  return { db, redis, writes };
}

async function save(patch: Record<string, unknown>, dropped: string[] = []) {
  hold.dropped = dropped;
  const { db, redis, writes } = fakeDb();
  await new IPORepository(db as never, redis as never).updateReportingHolds('ipo-1', patch as never, { skipWinnerCompare: true });
  return writes[0];
}

describe('update() keeps registrar_id in step with the registrar name', () => {
  it('clears the old link when the new name is unknown', async () => {
    expect(await save({ registrar: 'Ankit Consultancy Pvt. Ltd.' })).toMatchObject({ registrarId: null });
  });

  it('links the firm a changed name resolves to, though the writer sent no id', async () => {
    expect(await save({ registrar: 'KFin Technologies Limited' })).toMatchObject({ registrarId: idOf('KFin') });
  });

  it('leaves the link alone when the name is unchanged', async () => {
    expect(await save({ registrar: STORED })).not.toHaveProperty('registrarId');
  });

  it('leaves the link alone for a writer that sends no name (undefined is not written)', async () => {
    expect(await save({ registrar: undefined, lotSize: 10 })).not.toHaveProperty('registrarId');
  });

  it('does not move the link when an admin hold drops the name', async () => {
    const written = await save({ registrar: 'KFin Technologies Limited', registrarId: idOf('KFin'), lotSize: 10 }, ['registrar']);
    expect(written).not.toHaveProperty('registrarId');
  });
});

describe('the admin write keeps registrar_id in step too', () => {
  it('clears the link for a name the table does not know', async () => {
    const { db, writes } = fakeDb();
    await IPORepository.applyAdminCorrigendumValue(db as never, 'ipo-1', 'registrar', 'Ankit Consultancy Pvt. Ltd.');
    expect(writes[0]).toMatchObject({ registrar: 'Ankit Consultancy Pvt. Ltd.', registrarId: null });
  });
});
