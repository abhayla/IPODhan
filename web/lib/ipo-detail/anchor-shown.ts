/**
 * OD-315: whether the IPO page shows its anchor block. An SME page shows it only for a round read from the
 * exchange's own report: the second site's figures alone do not prove an SME round (amends mockup v2).
 */
export function anchorBlockShown(i: {
  segment: string | null;
  frozen: boolean;
  anchor: { bidDate?: string | null; totalSharesOffered?: unknown; totalAmountRaised?: unknown; amountWithheld?: boolean; fromSecondSite?: boolean } | null | undefined;
}): boolean {
  if (i.frozen || !i.anchor) return false;
  if (i.segment !== 'SME') return true;
  const a = i.anchor;
  return !a.fromSecondSite && Boolean(a.bidDate) && a.totalSharesOffered != null && (a.totalAmountRaised != null || Boolean(a.amountWithheld));
}
