/**
 * OD-280: IPODhan gives no apply/skip verdict and no advice text on any public page or API
 * (no research-analyst registration, OD-125). This fails when such wording comes back.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const WEB = path.resolve(__dirname, '../../..');
const ROOTS = ['app', 'components', 'lib', 'public'];
// Not public: the admin console, batch scripts and the stale legacy schema copy.
const EXCLUDED = /(^|\/)(admin|scripts|node_modules)(\/|$)|\.test\.|\.md$|^lib\/db\/schema\.ts$/;

const BANNED: RegExp[] = [
  /not recommended/i,
  /(highly |strongly )?recommended (for (application|investment)|ipo)/i,
  /highly recommended/i,
  /(worth|good) (considering )?for investment|worth considering/i,
  /exercise caution/i,
  /weak fundamentals/i,
  /(below average|poor|average|good|exceptional|high-risk) ipo\b/i,
  /\((avoid|invest|consider|caution)\)/i,
  /\b(APPLY|SKIP)\b\s*:\s*['"`]/,
  /['"`](Apply|Consider|Skip|Subscribe|Avoid)['"`]\s*[,;}\n]/,
  /IPODhan Score: /,
  /verdict-?badge/i,
  /\.verdict\b.*(<|label|text)/i,
  /\b(Excellent|Good|Fair|Poor) \(\d/,
  /indicates better (value|valuation)|suggests better/i,
  /generally (viewed )?(positive|positively)/i,
];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (EXCLUDED.test(path.relative(WEB, full))) return [];
    if (statSync(full).isDirectory()) return files(full);
    return /\.(tsx?|jsx?|json|xml|txt|html)$/.test(name) ? [full] : [];
  });
}

export function adviceHits(text: string): string[] {
  return BANNED.filter((re) => re.test(text)).map(String);
}

describe('no verdict or advice wording on public pages and APIs', () => {
  it('catches the wording that was live on 23 Dec 2026', () => {
    for (const s of [
      'Weak fundamentals or poor valuation. Not recommended.',
      'Poor IPO with significant concerns. Not recommended for investment.',
      "return 'Poor (Avoid)';",
      "SKIP: 'Skip',",
      'Below average IPO. ',
      "{ label: 'Excellent (76-100)', value: '76-100' },",
      '<li>Lower P/E ratio generally indicates better value</li>',
    ]) expect(adviceHits(s), s).not.toEqual([]);
  });

  it('finds none in the web app', () => {
    const scanned = ROOTS.flatMap((r) => files(path.join(WEB, r)));
    expect(scanned.length).toBeGreaterThan(200);
    const hits = scanned.flatMap((f) =>
      adviceHits(readFileSync(f, 'utf8')).map((h) => `${path.relative(WEB, f)} ${h}`),
    );
    expect(hits).toEqual([]);
  });
});
