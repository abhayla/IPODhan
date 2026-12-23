/**
 * E-registrar-id-unknown-name: `ipos.registrar_id` must follow the stored registrar name, and the MUFG Intime
 * rename must resolve whichever of the two names the reference row carries. Names are the ones production holds
 * (GET /api/ipos, 23 Dec 2026).
 */
import { describe, expect, it } from 'vitest';
import { registrarIdForNameChange, resolveRegistrarId } from './registrar-matcher';
import fixture from './registrars.prod-2026-12-23.fixture';

const before = fixture.registrars;
const idOf = (shortName: string) => before.find((r) => r.shortName === shortName)!.id;
const LINK = idOf('Link Intime');
const after = before.map((r) => (r.id === LINK ? { ...r, name: 'MUFG Intime India Pvt Ltd', shortName: 'MUFG Intime' } : r));

describe('the MUFG Intime rename resolves before and after the reference row is renamed', () => {
  const names = [
    'MUFG Intime India Private Limited',
    'MUFG Intime India Pvt. Ltd.',
    'Link Intime India Private Limited',
    'LINK INTIME INDIA PRIVATE LIMITED',
    'MUFG Intime India Private Limited(formerly Link Intime India Private Limited)',
    'Link Intime',
    'MUFG Intime',
  ];
  it.each(names)('%s', (name) => {
    expect(resolveRegistrarId(name, before)).toBe(LINK);
    expect(resolveRegistrarId(name, after)).toBe(LINK);
  });
});

describe('production spellings that had no link', () => {
  it.each([
    ['M/s Bigshare Services Private Limited', 'Bigshare'],
    ['Maashitla Securities Pvt Limited', 'Maashitla'],
    ['MAASHITLA SECURITRIES PRIVATE LIMITED', 'Maashitla'],
  ])('%s', (name, shortName) => {
    expect(resolveRegistrarId(name, before)).toBe(idOf(shortName));
  });

  it('a registrar that is not in the table stays unmatched', () => {
    expect(resolveRegistrarId('Ankit Consultancy Pvt. Ltd.', before)).toBeNull();
  });
});

describe('registrarIdForNameChange', () => {
  const stored = 'Link Intime India Private Limited';
  it('clears the link when the new name is not in the table', () => {
    expect(registrarIdForNameChange(stored, 'Ankit Consultancy Pvt. Ltd.', before)).toBeNull();
  });
  it('moves the link to the firm the new name resolves to', () => {
    expect(registrarIdForNameChange(stored, 'KFin Technologies Limited', before)).toBe(idOf('KFin'));
  });
  it('clears the link when the name is removed', () => {
    expect(registrarIdForNameChange(stored, null, before)).toBeNull();
  });
  it('leaves the link alone when the name does not change', () => {
    expect(registrarIdForNameChange(stored, '  link intime india private limited ', before)).toBeUndefined();
    expect(registrarIdForNameChange(null, null, before)).toBeUndefined();
  });
});
