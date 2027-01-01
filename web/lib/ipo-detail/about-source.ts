/**
 * The source line under "About <company>": the words come from who wrote ipos.companyDescription, read from
 * field_sources. No record, or a read that fails, prints no line rather than a guessed one.
 */
import { publicSourceCode, writerSource } from '@/lib/services/provenance-field-groups';
import type { FieldProvenance } from '@/lib/repositories/ipo-field-plan-repository';

export async function readAboutSource(
  load: () => Promise<unknown>,
  context: object,
  log: { error(o: object, m: string): void }
): Promise<Pick<FieldProvenance, 'chosenSource' | 'chosenDocumentType' | 'confirmedAt'> | null> {
  try {
    const row = (await load()) as { source?: string | null; dataLineage?: unknown } | null;
    const source = row?.source;
    // field_sources records when the row was written, not when the source was read, so no date is printed.
    // The About block is a client component: a third-party code is replaced before it is sent to the browser.
    return source ? writerSource(publicSourceCode(source)!, row?.dataLineage) : null;
  } catch (error) {
    const err = error as Error & { cause?: { message?: string; code?: string } };
    log.error(
      { ...context, err: err.message, cause: err.cause?.message, code: err.cause?.code },
      'about source read failed: no source line shown'
    );
    return null;
  }
}
