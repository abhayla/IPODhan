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
// A "(3)" footnote marker starts a new statement only at the start of the quote or right after a
// sentence end; mid-sentence ("no guarantee (1) our Company has ...") it is part of the sentence
// and never splits it. An abbreviation's period ("i.e.", "Ltd.", "Rs.", "No.") is not a sentence
// end. Letter and roman markers "(a)" / "(ii)" never split: a quote that needs them fails closed.
// A bare newline is a PDF line wrap, not a boundary: the quote is whitespace-collapsed first.
const ABBREVIATION = 'i\\.e|e\\.g|viz|etc|vs|Ltd|Pvt|Inc|Co|Rs|No|Nos|Re';
const SENTENCE_END = new RegExp(
  `(?<!\\b(?:${ABBREVIATION}))[.;!?]\\s+(?=[A-Z])|;|(?:^|(?<=[.;!?]\\s))(?<!\\b(?:${ABBREVIATION})\\.\\s)\\(\\d{1,2}\\)`,
  'g',
);
const NEGATION_RIGHT_BEFORE_CUE = /\b(?:no(?!\.)|nil|never)\s+$/i;

type CueReading = 'positive' | 'negated' | 'ambiguous';

// "No Pre-IPO Placement has been undertaken": the negation sits directly on the cue, so the
// quote says the placement did not happen. A negation elsewhere in the sentence ("not more than
// 50% of the Net Issue ... has undertaken a Pre-IPO Placement") cannot be tied to the cue, so
// the quote supports neither value.
function readCue(quote: string, cueStart: number): CueReading {
  const before = quote.slice(Math.max(0, cueStart - NEGATION_REACH_CHARS), cueStart);
  let sentenceStart = 0;
  for (const end of before.matchAll(SENTENCE_END)) sentenceStart = (end.index ?? 0) + end[0].length;
  const sentence = before.slice(sentenceStart);
  if (!NEGATION_WORD.test(sentence)) return 'positive';
  return NEGATION_RIGHT_BEFORE_CUE.test(sentence) ? 'negated' : 'ambiguous';
}

function snakeCase(field: string): string {
  return field.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
}

// Fields without a rule keep the old behaviour (a boolean is accepted); the first new yes/no
// field adds its row here.
export function quoteSupportsBoolean(field: string | undefined, value: boolean, quote: string): boolean {
  const rule = field ? BOOLEAN_QUOTE_RULES[snakeCase(field)] : undefined;
  if (!rule) return true;
  quote = quote.replace(/\s+/g, ' ').trim();
  if (!rule.label.test(quote)) return false;
  const cue = rule.positive.exec(quote);
  const reading = cue && !rule.conditional?.test(quote) ? readCue(quote, cue.index) : 'negated';
  if (reading === 'ambiguous') return false;
  const happened = reading === 'positive';
  return happened === value;
}
