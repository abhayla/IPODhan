// A yes/no value must be backed by its quote (D36 rule 3). The quote has to name the thing the
// field is about (the label) and, for true, state it in a positive form. Field names arrive as
// drizzle keys (preIpoPlacement) at the live doors and snake_case in tests; both are read. No negation words are
// scanned: "No. of Equity Shares" and "shall not exceed 20%" are normal prospectus wording and
// must never decide the answer. A cue that fits the opposite value is refused instead.

type BooleanQuoteRule = {
  label: RegExp;
  // True only when the document states the thing as happening, planned or sized.
  positive: RegExp;
  // A sentence that makes the placement conditional never counts as a cue.
  conditional?: RegExp;
};

const PRE_IPO_LABEL = /pre[\s-]*ipo\s+placement/i;

export const BOOLEAN_QUOTE_RULES: Record<string, BooleanQuoteRule> = {
  pre_ipo_placement: {
    label: PRE_IPO_LABEL,
    // Spec 2.5.4: the flag records THAT a placement happened. A planned or conditional one ("may
    // consider", "subject to reduction by a Pre-IPO Placement of up to") is not a cue, and the
    // verb must sit right after has/have/had, so "has not undertaken" is not a cue either.
    positive: new RegExp(
      [
        `\\b(?:has|have|had)\\s+(?:,[^,]{0,120},\\s*)?(?:undertaken|completed|allotted|issued|made)\\s+(?:a|the|its)\\s+pre[\\s-]*ipo\\s+placement`,
        `pre[\\s-]*ipo\\s+placement\\s+(?:was|has\\s+been|have\\s+been)\\s+(?:undertaken|completed|made|concluded)`,
        `(?:completed|concluded)\\s+(?:the|a|its)\\s+pre[\\s-]*ipo\\s+placement`,
      ].join('|'),
      'i',
    ),
    // "allotted pursuant to the Pre-IPO Placement, if undertaken" is lock-in boilerplate.
    conditional: /\bif\s+(?:any|undertaken|completed|made|so)\b/i,
  },
};

function snakeCase(field: string): string {
  return field.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
}

// Fields without a rule keep the old behaviour (a boolean is accepted); the first new yes/no
// field adds its row here.
export function quoteSupportsBoolean(field: string | undefined, value: boolean, quote: string): boolean {
  const rule = field ? BOOLEAN_QUOTE_RULES[snakeCase(field)] : undefined;
  if (!rule) return true;
  if (!rule.label.test(quote)) return false;
  const happened = rule.positive.test(quote) && !rule.conditional?.test(quote);
  return happened === value;
}
