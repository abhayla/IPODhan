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
