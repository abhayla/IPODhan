/**
 * Page 1 of a SCANNED filing, read by OCR so the issuer proof can judge it (OD-275).
 *
 * Returns the OCR text, or null when OCR itself could not run (no Python, no backend, out of
 * memory, box lock busy, timeout). null is a fact about the machine, not about the document: the caller keeps
 * the old skip, so an OCR outage never stops documents arriving.
 */
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import logger from '../utils/logger.js';
import { withLowPriority } from '../utils/low-priority-spawn.js';
import { pythonBin } from '../utils/python-bin.js';

export const COVER_OCR_TIMEOUT_MS = 180_000;

export type CoverOcr = (pdf: Buffer) => Promise<string | null>;

export const ocrCoverText: CoverOcr = async (pdf) => {
  let dir: string | null = null;
  try {
    dir = await mkdtemp(path.join(tmpdir(), 'cover-ocr-'));
    const file = path.join(dir, 'cover.pdf');
    await writeFile(file, pdf);
    const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'read_cover_ocr.py');
    const wrapped = withLowPriority(pythonBin(), [script, file]);
    const { stdout } = await promisify(execFile)(wrapped.bin, wrapped.args, {
      encoding: 'utf8',
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
      maxBuffer: 8 * 1024 * 1024,
      timeout: COVER_OCR_TIMEOUT_MS,
    });
    const parsed = JSON.parse(String(stdout)) as { pages?: { text?: string }[]; error?: string };
    if (parsed.error || !parsed.pages) throw new Error(parsed.error ?? 'no pages in OCR output');
    return parsed.pages.map((p) => p.text ?? '').join('\n');
  } catch (error) {
    const e = error as Error & { code?: unknown };
    logger.warn({ error: e.message.slice(0, 500), code: e.code }, 'Cover OCR could not run: company check skipped');
    return null;
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
};
