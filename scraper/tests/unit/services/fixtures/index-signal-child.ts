// Child process for index-signal-real-child.test.ts: loads the REAL src/index.ts (its entrypoint guard keeps main() from
// running on import, so only its top-level wiring runs), records one shadow write, then idles until the parent signals it.
// CHILD_MODE=job adds a handler shaped like the jobs' own (finishRunOnSignal, then process.exit(130)).
import { shadowGate } from '@ipodhan/shared/write-path';
import { finishRunOnSignal } from '../../../../src/services/run-exit-sequence.js';

await import('../../../../src/index.js');

if (process.env.CHILD_MODE === 'job') {
  process.once('SIGTERM', () => { void finishRunOnSignal().finally(() => process.exit(130)); });
}

shadowGate({ door: 'child.door', source: 'NSE', fields: { lotSize: 50 } });
console.log('CHILD_READY', JSON.stringify({ sigterm: process.listenerCount('SIGTERM'), sigint: process.listenerCount('SIGINT') }));
setInterval(() => {}, 1000);
