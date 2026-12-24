import type { PagePe } from '@ipodhan/shared/utils/valuation';

/** OD-331: says where a P/E we did not calculate comes from. The RHP is named until a prospectus is filed. */
export function peSourceNote(pe: PagePe, documents: readonly { type: string }[] | null | undefined): string {
  if (pe.source === 'CHITTORGARH') {
    return `Backup source: Chittorgarh, last full-year profit over shares before the issue (FY${pe.fiscalYear}).`;
  }
  if (pe.source === 'PRICE_BAND_AD') return 'Printed in the price band advert.';
  const filed = (documents ?? []).some((d) => d.type === 'PROSPECTUS');
  return `Printed in the ${filed ? 'prospectus' : 'RHP'}.`;
}
