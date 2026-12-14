import { describe, it, expect, vi } from 'vitest';
import { unsafeSetForTool, readReport82ForLinkCheck } from '../../../scripts/lib/unsafe-link-for-tools.js';

describe('E1675: hand tools build the unsafe-link set only from a full list read', () => {
  it('refuses a short read before touching the database', async () => {
    const db = { execute: vi.fn() };
    await expect(unsafeSetForTool(db as never, [{ Company: 'x' }], 'tool-x')).rejects.toThrow(/below the floor/);
    expect(db.execute).not.toHaveBeenCalled();
  });
  it('refuses a saved list that is empty rather than treating every link as unlisted', async () => {
    await expect(unsafeSetForTool({ execute: vi.fn() } as never, [], 'tool-x')).rejects.toThrow(/refusing/);
  });
  it('a missing report file is an error, not an empty list', async () => {
    await expect(readReport82ForLinkCheck([2026], '/nonexistent/report.json')).rejects.toThrow();
  });
});
