import type { PagePe } from '@ipodhan/shared/utils/valuation';

/** OD-331: says where a P/E we did not calculate comes from. The RHP is named until a prospectus is filed. */
export function peSourceNote(pe: PagePe, documents: readonly { type: string }[] | null | undefined): string {
  if (pe.source === 'CHITTORGARH') {
    return `Backup source, Chittorgarh: FY${pe.fiscalYear} profit over shares held before the issue.`;
  }
  if (pe.source === 'PRICE_BAND_AD') return 'Printed in the price band advert.';
  const filed = (documents ?? []).some((d) => d.type === 'PROSPECTUS');
  return `Printed in the ${filed ? 'prospectus' : 'RHP'}.`;
}
