/** W1-20: the registered flag gives the same answer per site as the resolver in @ipodhan/shared. */
import { afterEach, describe, expect, it, vi } from 'vitest';

const ORIGINAL = { ...process.env };
/** vi.stubEnv writes the text "undefined" for an unset value, so unset is a delete here. */
const setEnv = (k: string, v: string | undefined) => { if (v === undefined) delete process.env[k]; else process.env[k] = v; };

async function flagFor(slot: string | undefined, value: string | undefined) {
  vi.resetModules();
  setEnv('DEPLOY_SLOT', slot);
  setEnv('ENABLE_EARLY_PAGE_JOIN', value);
  return (await import('../../../src/config/feature-flags.js')).FEATURE_FLAGS.ENABLE_EARLY_PAGE_JOIN;
}

describe('ENABLE_EARLY_PAGE_JOIN by site', () => {
  afterEach(() => { process.env = { ...ORIGINAL }; });

  it.each([
    ['staging', undefined, true],
    ['prod', undefined, false],
    [undefined, undefined, false],
    ['prod', 'true', true],
    ['staging', 'false', false],
  ])('site %s, server value %s -> %s', async (slot, value, expected) => {
    expect(await flagFor(slot, value)).toBe(expected);
  });
});
