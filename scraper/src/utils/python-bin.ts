/**
 * The Python the scraper's readers run under.
 *
 * The deploy sets PYTHON_BIN to the slot's virtualenv Python; the server has no bare `python` on
 * PATH. A reader that spawns the literal `python` works on a developer machine and fails on the
 * server with `nice: 'python': No such file or directory` (production, 2026-12-13, anchor reader).
 * Every reader takes its binary from here.
 */
export function pythonBin(env: NodeJS.ProcessEnv = process.env): string {
  return env.PYTHON_BIN?.trim() || 'python';
}

/**
 * True when a recorded failure says the reader's program could not be started at all: `nice`
 * could not exec the interpreter (`nice: 'python': No such file or directory`). No byte of the
 * document was read, so the failure says nothing about the document (OD-194).
 */
export function readerNeverStarted(recordedError: string | null | undefined): boolean {
  if (!recordedError) return false;
  return /\bnice: .{0,200}?(no such file or directory|not found)/i.test(recordedError);
}

/** OD-194: how many reads that never started are re-admitted for one document before it waits. */
export const READER_NEVER_STARTED_CAP = 3;
