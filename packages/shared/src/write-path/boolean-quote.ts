// A yes/no value must be backed by its quote (D36 rule 3). The quote has to name the thing the
// field is about (the label) and, for true, state it in a positive form. Field names arrive as
// drizzle keys (preIpoPlacement) at the live doors and snake_case in tests; both are read.
// A TRUE needs a positive cue AND no negation word in the same sentence just before the cue
// ("No Pre-IPO Placement has been undertaken" is refused, the value stays blank). Negation after
// the cue and "No." / "Rs." abbreviations never decide: "No. of Equity Shares" and "shall not
// exceed 20%" are normal prospectus wording. A cue that fits the opposite value is refused.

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
        `\\b(?:has|have|had)(?:\\s*,[^,]{0,120},)?\\s+(?:undertaken|completed|allotted|issued|made)\\s+(?:a|the|its)\\s+pre[\\s-]*ipo\\s+placement`,
        `pre[\\s-]*ipo\\s+placement\\s+(?:was|has\\s+been|have\\s+been)\\s+(?:undertaken|completed|made|concluded)`,
      ].join('|'),
      'i',
    ),
    // "allotted pursuant to the Pre-IPO Placement, if undertaken" is lock-in boilerplate.
    conditional: /\bif\s+(?:undertaken|completed|made|so)\b|pre[\s-]*ipo\s+placement[^.;]{0,12}\bif\s+any\b/i,
  },
};

const NEGATION_REACH_CHARS = 80;
const NEGATION_WORD = /\b(?:no(?!\.)|not|nil|none|never|neither|nor|without)\b/i;
const SENTENCE_END = /(?<!\b(?:Rs|No|Nos|Re))[.;!?]\s+(?=[A-Z])|;/g;

function negatedBeforeCue(quote: string, cueStart: number): boolean {
  const before = quote.slice(Math.max(0, cueStart - NEGATION_REACH_CHARS), cueStart);
  let sentenceStart = 0;
  for (const end of before.matchAll(SENTENCE_END)) sentenceStart = (end.index ?? 0) + end[0].length;
  return NEGATION_WORD.test(before.slice(sentenceStart));
}

function snakeCase(field: string): string {
  return field.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
}

// Fields without a rule keep the old behaviour (a boolean is accepted); the first new yes/no
// field adds its row here.
export function quoteSupportsBoolean(field: string | undefined, value: boolean, quote: string): boolean {
  const rule = field ? BOOLEAN_QUOTE_RULES[snakeCase(field)] : undefined;
  if (!rule) return true;
  if (!rule.label.test(quote)) return false;
  const cue = rule.positive.exec(quote);
  const happened = cue !== null && !rule.conditional?.test(quote) && !negatedBeforeCue(quote, cue.index);
  return happened === value;
}
