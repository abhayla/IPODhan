/**
 * A document stored on one IPO that is, by its own printed CIN, another IPO's document.
 *
 * THE CASE (staging, read 2026-12-13 through provenance-readings.yml): Kanohar Electricals and
 * Glass Wall Systems (India) both opened 2026-09-08 with the same registrar. BSE's Kanohar record
 * linked `.../8888888/PreAnchor/Price_Band_20260903192213.zip`, whose bytes (sha256 acd5ae37...)
 * are the same as NSE's RATIOS_GLASSWALL.zip: a Glass Wall price band advertisement. It was read
 * onto the Kanohar row and wrote band 172-182 and lot 82 (Kanohar's are 601-632 and 23). The
 * advertisement printed Glass Wall's CIN (U74999MH2010PLC207187) while the Kanohar row already
 * held its own (U31909UP1972PLC003635); nothing compared the two.
 *
 * THE RULE. A document is refused whole, before any write, when the CIN it prints
 *   - is a well-formed CIN, and
 *   - is not this IPO's stored CIN, and
 *   - is the stored CIN of ANOTHER IPO row of a different company, and
 *   - that other IPO opens within TWIN_OPEN_WINDOW_DAYS of this one (both open dates known).
 *
 * Why "another IPO row owns it" and not "differs from the stored CIN": a company's CIN changes
 * when it converts from private to public (PTC to PLC) between DRHP and RHP, and an OCR read can
 * misread a character. Neither is evidence of a wrong document.
 *
 * Why the open-date window: the extractor reports the FIRST CIN in the text, which can be a
 * registrar's or lead manager's when the issuer's own is unreadable, and some of those companies
 * have had an IPO of their own and so own a row. Their issue was not open in the same month. Two
 * companies whose documents get crossed share an upload slot, so they open days apart.
 *
 * Why "a different company": an older row of the SAME company (an earlier issue, a duplicate, a
 * row still holding the pre-conversion CIN) is not another issuer.
 *
 * Not covered (named, not hidden): a wrong document that prints no CIN, or whose owner has no CIN
 * stored, or that arrives before either row has dates; a row whose stored CIN was itself taken
 * from a wrong document (it now equals the printed one). Detection for those is the nightly
 * comparison against the reference (scripts/audit-reference-diff.mjs).
 */

/** A CIN is exactly 21 alphanumerics (same shape test as packages/shared/src/utils/cin.ts, which the exports map does not publish). */
function normalizeCin(value: string | null | undefined): string | null {
  if (!value) return null;
  const cleaned = value.replace(/\s+/g, '').toUpperCase();
  return /^[A-Z0-9]{21}$/.test(cleaned) ? cleaned : null;
}

export const TWIN_OPEN_WINDOW_DAYS = 30;

export interface GuardIpo {
  id: string;
  cin?: string | null;
  slug?: string | null;
  companyName?: string | null;
  openDate?: Date | string | null;
}

export interface OtherIpoOwner {
  id: string;
  slug: string | null;
  companyName: string | null;
  cin: string;
}

export class DocumentBelongsToAnotherIpoError extends Error {
  readonly code = 'document_belongs_to_another_ipo';
  constructor(
    readonly ipo: GuardIpo,
    readonly owner: OtherIpoOwner,
    readonly documentRef: string
  ) {
    super(
      `document_belongs_to_another_ipo: ${documentRef} prints CIN ${owner.cin}, which is ` +
        `${owner.companyName ?? owner.slug ?? owner.id} (${owner.slug ?? owner.id}), not ` +
        `${ipo.companyName ?? ipo.slug ?? ipo.id} (stored CIN ${normalizeCin(ipo.cin ?? null) ?? 'none'}). ` +
        `Refusing the entire document; nothing written.`
    );
    this.name = 'DocumentBelongsToAnotherIpoError';
  }
}

function dayOf(value: Date | string | null | undefined): number | null {
  if (value == null) return null;
  const t = value instanceof Date ? value.getTime() : Date.parse(String(value).slice(0, 10) + 'T00:00:00Z');
  return Number.isFinite(t) ? Math.floor(t / 86_400_000) : null;
}

function companyKey(ipo: GuardIpo): string | null {
  const name = (ipo.companyName ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  return name === '' ? null : name.replace(/(private)?(limited|ltd)$/, '');
}

export function sameCompany(a: GuardIpo, b: GuardIpo): boolean {
  if (a.slug && b.slug && a.slug === b.slug) return true;
  const ka = companyKey(a);
  return ka !== null && ka === companyKey(b);
}

/**
 * The other IPO this document belongs to, or null when the document may be read for `ipo`.
 * `findByCin` returns every IPO row holding that CIN (IPORepository.findByCin).
 */
export async function otherIpoOwningDocument(
  ipo: GuardIpo,
  documentCin: string | null | undefined,
  findByCin: (cin: string) => Promise<ReadonlyArray<GuardIpo>>
): Promise<OtherIpoOwner | null> {
  const printed = normalizeCin(documentCin ?? null);
  if (!printed) return null;
  const stored = normalizeCin(ipo.cin ?? null);
  if (stored === printed) return null;

  const holders = await findByCin(printed);
  // A row of this same IPO holding the CIN (an alias after an admin replaced it) is this IPO's.
  if (holders.some((h) => h.id === ipo.id)) return null;

  const own = dayOf(ipo.openDate);
  for (const holder of holders) {
    if (sameCompany(ipo, holder)) continue;
    const theirs = dayOf(holder.openDate);
    if (own === null || theirs === null || Math.abs(own - theirs) > TWIN_OPEN_WINDOW_DAYS) continue;
    return { id: holder.id, slug: holder.slug ?? null, companyName: holder.companyName ?? null, cin: printed };
  }
  return null;
}
