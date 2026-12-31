import { describe, expect, it } from 'vitest';
import { REPLAY_270 } from './__fixtures__/early-join-replay-270';
import { companyNameRelation, decideEarlyJoin, differsOnlyInShriSpelling, type JoinRow } from './early-row';
import { DEFAULT_IDENTITY_RULES as R } from './rules';

// Requirement 1.18 on the workflow page (D255). One fixed rule decides, never a person.
const record = { name: 'Shriram Food Industry Limited', segment: 'SME', openDate: '2026-12-28', closeDate: '2026-12-30', priceMin: 100, priceMax: 105 };
const row = (id: string, name: string, over: Partial<JoinRow> = {}): JoinRow =>
  ({ id, name, segment: 'SME', openDate: '2026-12-28', closeDate: '2026-12-30', priceMin: 100, priceMax: 105, early: true, unkeyed: true, ...over });
const decide = (rec: Partial<typeof record> | object, rows: JoinRow[]) => decideEarlyJoin({ ...record, ...rec }, rows, R);
const BIND = { verdict: 'BIND', id: 'p' };
const NONE = { verdict: 'NONE' };
const day = (n: number) => new Date(Date.UTC(2026, 11, 28 + n)).toISOString().slice(0, 10);

describe('same name', () => {
  it.each([
    ['Shriram Food Industry', 'Shriram Food Industry Limited'],
    ['Oswal Cables', 'OSWAL CABLES LTD.'],
    ['Shriram Food', 'Shriram Foods Private Limited'],
    ['Mehta & Sons Agro', 'Mehta and Sons Agro Limited'],
    ['Eco Fuel Systems', 'Ecofuel Systems Limited'],
    ['Kamal Polyplast (India)', 'Kamal Polyplast Limited'],
    ['Transline Technologies', 'Transline Technology Limited'],
    ['Hi-Tech Pipes Coating', 'Hitech Pipes Coating Limited'],
    ['Zetwerk Manufacturing Businesses Ltd. (Zetwerk)', 'ZETWERK MANUFACTURING BUSINESSES LIMITED'],
    ['Kwality Pharma (Exports)', 'Kwality Pharma (Exports) Limited'],
    ['ICICI Prudential AMC', 'ICICI Prudential Asset Management Company Limited'],
  ])('%s / %s', (page, name) => {
    expect(companyNameRelation(page, name)).toBe('SAME');
    expect(decide({ name }, [row('p', page)])).toEqual(BIND);
  });

  it('joins within 180 days of the opening date, whatever the band says, and not beyond', () => {
    const page = [row('p', 'Shriram Food Industry')];
    expect(decide({ openDate: day(180), closeDate: day(182), priceMin: 130, priceMax: 140 }, page)).toEqual(BIND);
    expect(decide({ openDate: day(181) }, page)).toEqual(NONE);
    expect(decide({ openDate: null, closeDate: null, priceMin: null, priceMax: null }, page)).toEqual(BIND);
  });

  it('never joins across a board both state; an unstated board does not stop it', () => {
    expect(decide({ segment: 'MAINBOARD' }, [row('p', 'Shriram Food Industry')])).toEqual(NONE);
    expect(decide({ segment: null }, [row('p', 'Shriram Food Industry')])).toEqual(BIND);
  });

  it('holds two pages of the same name, and leaves a record to the page that already has this exchange key', () => {
    expect(decide({}, [row('p', 'Shriram Food Industry'), row('q', 'Shriram Food Industry Ltd')])).toMatchObject({ verdict: 'HOLD', reason: 'TWO_PAGES', ids: ['p', 'q'] });
    expect(decide({}, [row('o', 'Shriram Food Industry', { early: false, unkeyed: false })])).toEqual(NONE);
  });

  it('takes the page of the same name over a page whose name only starts it', () => {
    expect(decide({}, [row('s', 'Shriram Food'), row('p', 'Shriram Food Industry')])).toEqual(BIND);
  });
});

describe.each([
  ['a short name, last word exact', 'SHORT', 'Shriram Food'],
  ['one spelling slip in one word of 5 letters or more', 'SLIP', 'Shriran Food Industry'],
] as const)('%s', (_label, relation, page) => {
  const rows = [row('p', page)];
  it('joins only when opening date, closing date and price band are all present and equal', () => {
    expect(companyNameRelation(page, record.name)).toBe(relation);
    expect(decide({}, rows)).toEqual(BIND);
  });

  it.each([['openDate', day(1)], ['closeDate', day(5)], ['priceMin', 99], ['priceMax', 110]])('gives its own page when %s differs', (key, value) => {
    expect(decide({ [key]: value }, rows)).toEqual(NONE);
  });

  it.each(['openDate', 'closeDate', 'priceMin', 'priceMax'])('creates nothing while %s is missing on either side', (key) => {
    const held = { verdict: 'HOLD', reason: 'DATA_MISSING', ids: ['p'] };
    expect(decide({ [key]: null }, rows)).toEqual(held);
    expect(decide({}, [row('p', page, { [key]: null })])).toEqual(held);
  });
});

// 1.18: words in brackets are words of the name. Only (India), and a bracket that repeats the name, add nothing.
describe('words in brackets', () => {
  it.each([
    ['Kwality Pharma (Agra)', 'Kwality Pharma (Delhi) Limited'],
    ['Sunrise Industries (Unit Two)', 'Sunrise Industries (Unit Five) Limited'],
    ['Kwality Pharma (Agra)', 'Kwalty Pharma (Delhi) Limited'],
  ])('%s / %s is another company', (page, name) => {
    expect(companyNameRelation(page, name)).toBe('DIFFERENT');
    expect(decide({ name }, [row('p', page)])).toEqual(NONE);
  });

  it.each([
    ['Kwality Pharma', 'Kwality Pharma (Exports) Limited'],
    ['Kwality Pharma (Exports)', 'Kwality Pharma Limited'],
    ['Pine Labs', 'Pine Labs (Pine Labs One) Limited'],
    ['Fashnear (Meesho)', 'Fashnear Limited'],
  ])('%s / %s joins only as a short name does', (page, name) => {
    expect(companyNameRelation(page, name)).toBe('SHORT');
    expect(decide({ name }, [row('p', page)])).toEqual(BIND);
    expect(decide({ name, priceMax: 110 }, [row('p', page)])).toEqual(NONE);
    expect(decide({ name, priceMin: null }, [row('p', page)])).toMatchObject({ verdict: 'HOLD', reason: 'DATA_MISSING' });
  });
});

describe('any other difference is another company with its own page', () => {
  it.each([
    ['Shree Ganesh Textiles', 'Shree Ganesh Remedies Limited'],
    ['Sunrise Infra', 'Sunrise Infratech Limited'],
    ['Sunrise Infra', 'Sunrise Industries Limited'],
    ['Adani Power', 'Adani Ports Limited'],
    ['Laxmi India Finance', 'Laxmi Finance Limited'],
    ['Transline Technologies', 'Aegeus Technologies Limited'],
    ['Conceptia Technologies', 'Oneindig Technologies Limited'],
    ['Gujarat Peanut', 'Gujarat Toolroom Limited'],
    ['Maharaja Polyfab', 'Maharaja Polypack Limited'],
    ['Ganga Forging', 'Ganga Foundry Limited'],
    ['Krishna Strapping Solutions', 'Krishna Shipping Solutions Limited'],
    ['National Plastic Industries', 'National Plywood Industries Limited'],
    ['Jyoti Global Plast', 'Jyoti CNC Automation Limited'],
    ['Kamal Foods', 'Zenith Agro Processing Limited'],
    ['Shree Balaji Foods', 'Shree Balaji Metals'],
  ])('%s / %s, even on the same dates and band', (page, name) => {
    expect(companyNameRelation(page, name)).toBe('DIFFERENT');
    expect(decide({ name }, [row('p', page)])).toEqual(NONE);
  });
});

// Accepted limits of the approved rule (D255): pinned so that a change to them is a decision, not an accident.
describe('documented limits', () => {
  it.each([
    ['Vertex Technologies', 'Vertex Tech Engineering Limited'],
    ['Kamal Foods', 'Kamal Foods Exports Limited'],
    ['Sunrise Infra', 'Sunrise Infra Developers Limited'],
  ])('%s takes %s when dates and band are identical, and not otherwise', (page, name) => {
    expect(decide({ name }, [row('p', page)])).toEqual(BIND);
    expect(decide({ name, priceMax: 110 }, [row('p', page)])).toEqual(NONE);
  });

  it('Oswal Cables / Oswal Cable Industries gets a second page until CIN or ISIN joins them', () => {
    expect(decide({ name: 'Oswal Cable Industries Limited' }, [row('p', 'Oswal Cables')])).toEqual(NONE);
  });
});

describe('270 real BSE records with their Chittorgarh page names', () => {
  const lines = REPLAY_270;
  const pages = lines.map(([name, openDate, closeDate, cap], i) => row(String(i), name, { segment: null, openDate, closeDate, priceMin: null, priceMax: cap }));
  const run = (own: boolean) => lines.map(([, , , , name, openDate, closeDate, priceMin, priceMax], i) => {
    const d = decideEarlyJoin({ name, openDate, closeDate, priceMin, priceMax }, own ? pages : pages.filter((_, j) => j !== i), R);
    return d.verdict === 'BIND' ? (d.id === String(i) ? 'right' : `wrong ${name} -> ${pages[Number(d.id)].name}`) : d.verdict;
  });

  it('joins each to its own page, and holds only those whose bracket words the exchange does not state', () => {
    expect(lines).toHaveLength(270);
    const verdicts = run(true);
    expect(verdicts.filter((v) => v.startsWith('wrong') || v === 'NONE')).toEqual([]);
    expect(lines.filter((_, i) => verdicts[i] === 'HOLD').map((l) => l[0])).toEqual([
      'Acevector Ltd. (Snapdeal)',
      'National Stock Exchange of India Ltd. (NSE)',
      'Shree Balaji (Mala) Textiles Ltd. (Mala Saree)',
      'OnEMI Technology Solutions Ltd. (Kissht)',
    ]);
  });

  it('joins none to another page when its own page is missing', () => {
    expect(run(false).filter((v) => v !== 'NONE')).toEqual([]);
  });
});

describe('Shree, Shri and Sri are one word (requirement 3.2)', () => {
  const page = 'Shree Oswal Cables Limited';
  it.each([
    ['Shree Oswal Cables Limited', 'Shri Oswal Cables Limited'],
    ['Shree Oswal Cables Limited', 'SRI OSWAL CABLES LTD.'],
    ['Shri Oswal Cables', 'Sri Oswal Cables Limited'],
    ['Oswal Shree Cables', 'Oswal Sri Cables Limited'],
    ['Oswal Cables (Shree)', 'Oswal Cables (Shri) Limited'],
    ['Shree Shri Cables', 'Sri Sri Cables Limited'],
  ])('%s / %s', (a, b) => {
    expect(companyNameRelation(a, b)).toBe('SAME');
    expect(differsOnlyInShriSpelling(a, b)).toBe(true);
  });

  it.each([
    ['Shree Oswal Cables', 'Shri Oswal Wires'],
    ['Shree Oswal Cables', 'Shri Oswal Cable Industries'],
    ['Shri Ram Proteins', 'Shree Rama Proteins'],
    ['Shree Ram Proteins', 'Shriram Proteins'],
    ['Shreeram Proteins', 'Shriram Proteins'],
    ['Srinivasa Proteins', 'Shreenivasa Proteins'],
  ])('%s / %s is not read as one word', (a, b) => {
    expect(differsOnlyInShriSpelling(a, b)).toBe(false);
    expect(companyNameRelation(a, b)).not.toBe('SAME');
  });

  it.each(['MAINBOARD', 'SME'])('joins the early %s page when the dates and band agree', (segment) => {
    expect(decide({ name: 'Shri Oswal Cables Limited', segment }, [row('p', page, { segment })])).toEqual(BIND);
  });

  it.each([
    ['open date', { openDate: day(2) }],
    ['lower band', { priceMin: 90 }],
    ['upper band', { priceMax: 110 }],
  ])('another company when the %s differs: not joined, not held on the name', (_what, over) => {
    expect(decide({ name: 'Shri Oswal Cables Limited' }, [row('p', page, over)])).toEqual(NONE);
    expect(decide({ name: 'Shri Oswal Cables Limited' }, [row('p', page, { ...over, status: 'LISTED' })])).toEqual(NONE);
  });

  it.each(['MAINBOARD', 'SME'])('%s: opening one day off with nothing else to go by is held, not made twice', (segment) => {
    for (const openDate of [day(1), day(-1)]) {
      expect(decide({ name: 'Shri Oswal Cables Limited', segment }, [row('p', page, { segment, openDate })])).toMatchObject({ verdict: 'HOLD', reason: 'NAME_VARIANT', ids: ['p'] });
    }
  });

  it('two different symbols are held; the same symbol joins whatever the dates and band', () => {
    const rows = [row('p', page, { symbol: 'PXS' })];
    expect(decide({ name: 'Shri Oswal Cables Limited', symbol: 'ZZQ' }, rows)).toMatchObject({ verdict: 'HOLD', reason: 'NAME_VARIANT' });
    expect(decide({ name: 'Shri Oswal Cables Limited', symbol: ' pxs ', openDate: day(12), priceMin: 90 }, rows)).toEqual(BIND);
    expect(decide({ name: 'Shri Oswal Cables Limited', symbol: 'ZZQ', openDate: day(12) }, rows)).toEqual(NONE);
  });

  it('the page of the very same spelling outranks the other spelling', () => {
    const rows = [row('p', 'Shri Oswal Cables'), row('q', page)];
    expect(decide({ name: 'Shri Oswal Cables Limited' }, rows)).toEqual(BIND);
  });
});
