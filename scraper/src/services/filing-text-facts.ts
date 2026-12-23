/**
 * Document reading PR 3b: the company's own words in an offer document (scripts/offer_text_facts.py):
 * About, strengths, objects of the issue and the selling shareholders, judged by the new-field gate. Pure.
 *
 * Each writes only while its switch is on (all off by default), after live IPOs are hand-checked.
 */
import { gateNewFields, type FieldCell, type NewFieldContext } from '@ipodhan/shared/write-path';
import { rowKeyForName } from '@ipodhan/shared/utils/company-name-normalizer';
import type { ExtractedField } from './filing-persister';

export const TEXT_FACT_SWITCHES = {
  about: 'ENABLE_DOC_ABOUT',
  strengths: 'ENABLE_DOC_STRENGTHS',
  /** On: the objects table is saved only when every row quotes its printed amount and passes the checks. */
  objectsQuoted: 'ENABLE_DOC_OBJECTS_QUOTED',
  sellingShareholders: 'ENABLE_DOC_SELLING_SHAREHOLDERS',
} as const;
export type TextFactSwitches = Record<keyof typeof TEXT_FACT_SWITCHES, boolean>;

export const textFactSwitches = (env: NodeJS.ProcessEnv = process.env): TextFactSwitches =>
  Object.fromEntries(
    Object.entries(TEXT_FACT_SWITCHES).map(([key, name]) => [key, env[name] === 'true'])
  ) as TextFactSwitches;

export interface SellingShareholderRow {
  name: string;
  normalizedName: string;
  holderType: string | null;
  sharesOffered: number | null;
  amountInr: number | null;
}

export interface TextFacts {
  about: string | null;
  strengths: string[] | null;
  sellers: SellingShareholderRow[];
  /** A final document states there is no offer for sale: an older list is now wrong. */
  clearSellers: boolean;
  /** True when the objects switch is on: the text-read table must not be saved in its place. */
  dropObjectives: boolean;
  /** Objects read from the ruled table, when the objects switch is on and every check passed. */
  objectives: Array<{ sno: number; description: string; amount: number | null }> | null;
  refused: string[];
}

export interface TextFactsInput {
  fields: Readonly<Record<string, ExtractedField>>;
  docType: 'RHP' | 'DRHP' | 'PROSPECTUS' | 'PRICE_BAND_AD';
  context: NewFieldContext;
  switches: TextFactSwitches;
  today: string;
}

type Item = Record<string, unknown>;

export function textFactsFromExtraction(input: TextFactsInput): TextFacts {
  const out: TextFacts = { about: null, strengths: null, sellers: [], clearSellers: false, dropObjectives: false, objectives: null, refused: [] };
  // The readers run on offer documents only; the advertisement keeps its own readers.
  if (input.docType === 'PRICE_BAND_AD') return out;

  const field = (name: string) => {
    const f = input.fields[name] as (ExtractedField & { quote?: unknown }) | undefined;
    if (!f?.check?.passed || f.value === null || f.value === undefined) return null;
    // A scanned page's words are not used: one misread letter is a wrong name or sentence on the page.
    return f.source_text && f.source_text !== 'TEXT' ? null : f;
  };
  // Stored pages count from 1; the extractor counts from 0.
  const pageOf = (v: unknown) => (typeof v === 'number' ? v + 1 : null);
  const items = (name: string): Item[] | null => {
    const v = field(name)?.value;
    return Array.isArray(v) && v.length > 0 ? (v as Item[]) : null;
  };
  const listCell = (rows: Item[]): FieldCell => ({
    status: 'STATED',
    items: rows.map((r) => ({ ...r, page: pageOf(r.page) })),
  });

  const cells: Record<string, FieldCell> = {};
  const about = field('about_company');
  if (input.switches.about && about && typeof about.value === 'string') {
    cells.company_description = {
      status: 'STATED',
      value: about.value,
      quote: typeof about.quote === 'string' ? about.quote : undefined,
      page: pageOf(about.page) ?? undefined,
    };
  }
  const strengths = input.switches.strengths ? items('competitive_strengths') : null;
  if (strengths) cells.competitive_strengths = listCell(strengths);
  const sellers = input.switches.sellingShareholders ? items('selling_shareholders') : null;
  // Sellers are shown only when their total can be held against the offer for sale.
  const inShares = sellers?.some((r) => typeof r.sharesOffered === 'number') ?? false;
  const rupees = sellers?.reduce((sum, r) => sum + (typeof r.amountInr === 'number' ? r.amountInr : 0), 0) ?? 0;
  const { ofsShares, ofsIssueInr } = input.context;
  if (inShares && sellers!.some((r) => typeof r.sharesOffered !== 'number')) {
    out.refused.push('selling_shareholders: share counts and rupee-only rows are mixed, the total cannot be checked');
  } else if (sellers && (inShares ? ofsShares == null : ofsIssueInr == null)) {
    out.refused.push('selling_shareholders: the offer for sale size is not read, the total cannot be checked');
  } else if (sellers && !inShares && rupees > ofsIssueInr! * 1.005) {
    out.refused.push('selling_shareholders: the sellers add up to more than the offer for sale');
  } else if (sellers) {
    cells.selling_shareholders = listCell(sellers);
  }
  const finishSellers = () => {
    // Only the document's own "no offer for sale" removes a stored list; a miss or a refusal keeps it
    // (spec section 6, OD-153/160).
    const read = input.fields.selling_shareholders as { value?: unknown; check?: { detail?: unknown } } | undefined;
    out.clearSellers =
      input.switches.sellingShareholders &&
      input.docType !== 'DRHP' &&
      read?.value === null &&
      read.check?.detail === 'no_offer_for_sale';
  };
  // Switch on: only the ruled-table reading may be saved; with none, the stored list is kept.
  out.dropObjectives = input.switches.objectsQuoted;
  const objects = input.switches.objectsQuoted ? items('objects_table') : null;
  if (objects && input.context.freshIssueInr == null) {
    // The total cannot be checked against the fresh issue, so the switch's promise is not met.
    out.dropObjectives = true;
    out.refused.push('objectives: the fresh issue amount is not read, the total cannot be checked');
  } else if (objects?.some((r) => r.check === 'no_amount_printed' || !/^[A-Z]/.test(String(r.label)))) {
    // A row whose amount was not read: the table is not whole, so none of it is shown.
    out.dropObjectives = true;
    out.refused.push('objectives: a row is broken (no amount from its own line, or a cut label)');
  } else if (objects) {
    const page = input.fields.objects_table?.page;
    cells.objectives = listCell(
      objects.map((r) => ({
        sno: r.serial,
        description: r.label,
        amount: r.amount_cr ?? null,
        printedAmount: r.printed_amount ?? null,
        quote: r.quote,
        page,
      }))
    );
  }
  if (Object.keys(cells).length === 0) {
    finishSellers();
    return out;
  }

  const verdicts = gateNewFields({
    door: 'filing-text-facts',
    source: input.docType,
    cells,
    context: input.context,
    today: input.today,
  });
  const passed = (key: string): boolean => {
    const verdict = verdicts[key];
    if (!verdict) return false;
    if (!verdict.ok) out.refused.push(`${key}: ${verdict.issues.map((i) => i.message).join('; ')}`);
    return verdict.ok;
  };

  if (passed('company_description')) out.about = cells.company_description.value as string;
  if (passed('competitive_strengths')) out.strengths = strengths!.map((s) => String(s.text));
  if (passed('selling_shareholders')) {
    const rows = sellers!.map((s) => ({
      name: String(s.name),
      normalizedName: rowKeyForName(String(s.name)) ?? '',
      holderType: typeof s.holderType === 'string' ? s.holderType : null,
      sharesOffered: typeof s.sharesOffered === 'number' ? s.sharesOffered : null,
      amountInr: typeof s.amountInr === 'number' ? s.amountInr : null,
    }));
    const keys = new Set(rows.map((r) => r.normalizedName));
    // Two names that share one key would lose a seller on insert: none are saved.
    if (keys.size === rows.length && !keys.has('')) out.sellers = rows;
    else out.refused.push('selling_shareholders: two rows carry the same name');
  }
  if (cells.objectives && passed('objectives')) {
    out.objectives = objects!.map((r) => ({
      sno: r.serial as number,
      description: String(r.label),
      amount: typeof r.amount_cr === 'number' ? r.amount_cr : null,
    }));
  }
  finishSellers();
  return out;
}
