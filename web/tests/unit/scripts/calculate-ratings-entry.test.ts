import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

// OD-172: the documented repair command is `npm run calculate-ratings --workspace=web -- --gmp-repair`
// (dry run). The npm script once ran a legacy web/scripts copy that ignored every flag, wrote ratings
// at once and flushed Redis, so the "dry run" would have written. The entry must be the flag-aware script.
describe('calculate-ratings npm entry', () => {
  const webRoot = resolve(__dirname, '../../..');
  const pkg = JSON.parse(readFileSync(resolve(webRoot, 'package.json'), 'utf8'));
  const command: string = pkg.scripts['calculate-ratings'];
  const target = command.replace(/^tsx\s+/, '').trim();

  it('runs the script that implements --gmp-repair and its dry-run default', () => {
    expect(target).toBe('lib/scripts/calculate-ratings.ts');
    const source = readFileSync(resolve(webRoot, target), 'utf8');
    expect(source).toContain("process.argv.includes('--gmp-repair')");
    expect(source).toContain("process.argv.includes('--apply')");
  });

  it('leaves no flag-blind legacy copy behind', () => {
    expect(existsSync(resolve(webRoot, 'scripts/calculate-ratings.ts'))).toBe(false);
  });
});
