// A yes/no value must be backed by its quote (D36 rule 3). The quote has to name the thing the
// field is about (the label) and, for true, state it in a positive form. No negation words are
// scanned: "No. of Equity Shares" and "shall not exceed 20%" are normal prospectus wording and
// must never decide the answer. A cue that fits the opposite value is refused instead.

type BooleanQuoteRule = {
  label: RegExp;
  // True only when the document states the thing as happening, planned or sized.
  positive: RegExp;
};

const PRE_IPO_LABEL = /pre[\s-]*ipo\s+placement/i;

export const BOOLEAN_QUOTE_RULES: Record<string, BooleanQuoteRule> = {
  pre_ipo_placement: {
    label: PRE_IPO_LABEL,
    positive: new RegExp(
      [
        `pre[\\s-]*ipo\\s+placement\\s*(?:\\([^)]{0,80}\\)\\s*)?(?:of|for|up\\s+to|aggregating|amounting|not\\s+exceeding|at\\s+its\\s+discretion)\\b`,
        `(?:may|propose[sd]?\\s+to|intends?\\s+to|will|shall|has|have)\\s+(?:,[^,]{0,120},\\s*)?(?:consider|undertak|complet|carri|rais|offer|allot)\\w*[^.]{0,120}pre[\\s-]*ipo\\s+placement`,
        `pre[\\s-]*ipo\\s+placement[^.]{0,60}(?:₹|rs\\.?|inr)\\s*\\d`,
      ].join('|'),
      'i',
    ),
  },
};

// Fields without a rule keep the old behaviour (a boolean is accepted); the first new yes/no
// field adds its row here.
export function quoteSupportsBoolean(field: string | undefined, value: boolean, quote: string): boolean {
  const rule = field ? BOOLEAN_QUOTE_RULES[field] : undefined;
  if (!rule) return true;
  if (!rule.label.test(quote)) return false;
  return rule.positive.test(quote) === value;
}
