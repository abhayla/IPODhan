import pino from 'pino';
import { logger } from './logger';

type AsyncStream = { fd?: number; sync?: boolean; destroyed?: boolean; flushSync?: () => void };

/**
 * Makes the logger's remaining lines synchronous. Pino's default stdout stream is async: a line logged just before a
 * self-kill by signal sits in a libuv write that the kill can beat, and `flushSync()` cannot reach a write already in
 * flight. So: flush what is queued, then swap the logger onto a synchronous stream on the same fd. Call it before the
 * last lines are logged. Never throws; a stream that is already sync, closed or not a file descriptor is left alone.
 */
export function makeLoggerSync(target: object = logger): void {
  try {
    const holder = target as Record<symbol, unknown>;
    const stream = holder[pino.symbols.streamSym] as AsyncStream | undefined;
    if (!stream || stream.sync || stream.destroyed || typeof stream.fd !== 'number' || stream.fd < 0) return;
    try { stream.flushSync?.(); } catch { /* a write in flight or a full pipe: the sync stream below takes over */ }
    holder[pino.symbols.streamSym] = pino.destination({ fd: stream.fd, sync: true });
  } catch {
    // nothing more can be done at exit
  }
}
