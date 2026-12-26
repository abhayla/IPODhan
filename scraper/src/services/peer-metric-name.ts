/**
 * A KPI table read as a peer table stores its row labels as companies (Eco Fuel: "Total Income (Rs in Lakh)",
 * "PAT Margin (%)"). No company is named this way, so such a row is never written and may be removed.
 */
const METRIC_LABEL_RX =
  /₹|\(%\)|\b(?:margin|ebitda|measures|total income|revenue|profit after tax|net\s+worth|return on|ro(?:e|ce|nw))\b/i;

export function isMetricLabelName(name: string): boolean {
  return METRIC_LABEL_RX.test(name);
}
