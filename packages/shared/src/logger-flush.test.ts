import { describe, it, expect } from 'vitest';
import pino from 'pino';
import { makeLoggerSync } from './logger-flush';

describe('makeLoggerSync', () => {
  it('swaps an async fd stream for a sync one on the same fd', () => {
    const log = pino(pino.destination({ fd: 2, sync: false }));
    const before = (log as unknown as Record<symbol, { sync: boolean }>)[pino.symbols.streamSym];
    expect(before.sync).toBe(false);
    makeLoggerSync(log);
    const after = (log as unknown as Record<symbol, { sync: boolean; fd: number }>)[pino.symbols.streamSym];
    expect(after.sync).toBe(true);
    expect(after.fd).toBe(2);
  });

  it('leaves an already-sync stream alone and never throws on a bad target', () => {
    const log = pino(pino.destination({ fd: 2, sync: true }));
    const s = (log as unknown as Record<symbol, unknown>)[pino.symbols.streamSym];
    makeLoggerSync(log);
    expect((log as unknown as Record<symbol, unknown>)[pino.symbols.streamSym]).toBe(s);
    expect(() => makeLoggerSync({})).not.toThrow();
  });
});
