/**
 * OD-302: the one slot rule for switches decided in code. A listed switch that no server file sets is ON
 * in staging and OFF in production (unless proven, below) and in an unknown slot; an explicit server value
 * always wins. Turning production on is a reviewed change here after the proof.
 */
export const SLOT_DECIDED_SWITCHES = [
  'ENABLE_DOC_ABOUT',
  'ENABLE_DOC_STRENGTHS',
  'ENABLE_IPO_STRENGTHS',
  'ENABLE_DOC_RESERVATION',
  'ENABLE_IPO_MAX_APPLICANTS',
  'ENABLE_DOC_MARKET_MAKER_SHARES',
  'ENABLE_DOC_ISSUE_SIZE_SHARES',
  'ENABLE_DOC_SHARE_COUNTS',
  'ENABLE_IPO_SHARE_COUNTS',
  'ENABLE_DOC_PRE_IPO_PLACEMENT',
  'ENABLE_DOC_SELLING_SHAREHOLDERS',
  'ENABLE_IPO_SELLING_SHAREHOLDERS',
  'ENABLE_DOC_LM_COMBINED_RECORD',
  'ENABLE_DOC_OBJECTS_QUOTED',
  'ENABLE_DOCUMENT_FINANCIAL_TABLES',
  'ENABLE_SHAREHOLDING_BLOCK',
] as const;

/**
 * OD-314: slot-decided switches value-checked and now on in production too. Unset is still off with no
 * known slot, and an explicit server value still wins (`false` switches it off).
 */
export const PRODUCTION_PROVEN_SWITCHES = [
  'ENABLE_IPO_MAX_APPLICANTS',
  'ENABLE_IPO_SHARE_COUNTS',
  'ENABLE_IPO_SELLING_SHAREHOLDERS',
  // OD-318: measured against the filings.
  'ENABLE_DOC_STRENGTHS',
  'ENABLE_IPO_STRENGTHS',
  'ENABLE_DOC_OBJECTS_QUOTED',
  // OD-322: the offer-document share and seller readers; a draft writes none of them.
  'ENABLE_DOC_ISSUE_SIZE_SHARES',
  'ENABLE_DOC_SHARE_COUNTS',
  'ENABLE_DOC_SELLING_SHAREHOLDERS',
  // OD-319: measured against the filings.
  'ENABLE_DOC_RESERVATION',
  'ENABLE_DOC_ABOUT',
  // OD-335: borrowings, ratios and balance sheet tables read from the offer document.
  'ENABLE_DOCUMENT_FINANCIAL_TABLES',
] as const satisfies readonly (typeof SLOT_DECIDED_SWITCHES)[number][];

export type SwitchEnv = Readonly<Record<string, string | undefined>>;

const TRUTHY = new Set(['true', '1', 'yes', 'on']);
const FALSY = new Set(['false', '0', 'no', 'off']);

/**
 * Unset follows the slot. Anything set but not a recognised spelling, empty included (an unexpanded
 * template variable), is logged and read as off, never as the slot default.
 */
export function slotAwareSwitch(name: string, env: SwitchEnv = process.env): boolean {
  const explicit = env[name];
  if (explicit === undefined) {
    if (env.DEPLOY_SLOT === 'prod') return (PRODUCTION_PROVEN_SWITCHES as readonly string[]).includes(name);
    return env.DEPLOY_SLOT === 'staging';
  }
  const normalized = explicit.trim().toLowerCase();
  if (normalized === '') {
    console.warn(
      `slotAwareFlagDefault: ${name} is explicitly set but empty — treating as unrecognised (fail-closed to false), not the slot default. This usually means a deploy-template variable (e.g. FLAG=\${SOMEVAR}) that did not expand — fix the template.`
    );
    return false;
  }
  if (TRUTHY.has(normalized)) return true;
  if (FALSY.has(normalized)) return false;
  console.warn(
    `slotAwareFlagDefault: unrecognised value ${name}=${explicit} — treating as false (fail-closed), not the slot default.`
  );
  return false;
}

/** A listed switch follows the slot rule; every other one is on only when set to exactly "true". */
export function switchOn(name: string, env: SwitchEnv = process.env): boolean {
  return (SLOT_DECIDED_SWITCHES as readonly string[]).includes(name) ? slotAwareSwitch(name, env) : env[name] === 'true';
}
