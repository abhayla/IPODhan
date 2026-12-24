#!/usr/bin/env node
// Effective ENABLE_ flag values per slot, so the pre-flight compares what each slot RUNS, not which
// lines its env file happens to contain (B8, 14 Dec 2026).
//
// Why: seven flags are slot-aware in code (feature-flags.ts slotAwareFlagDefault: unset means ON in
// staging and OFF in prod). Staging has no line for them, so comparing env-file lines said "none missing"
// while prod ran them OFF. The slot-aware set is read from the code, never typed here.
//
//   effective-flags.mjs <feature-flags.ts> <staging scraper.env> <prod scraper.env> [accepted.json]
// Prints one line per flag whose effective value differs between the slots (names and on/off only, values
// are never printed). Exit 1 when a difference is not listed in accepted.json (flag, reason, tracker).
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const TRUTHY = new Set(['true', '1', 'yes', 'on']);

export function slotAwareFlags(source) {
  return [...source.matchAll(/slotAwareFlagDefault\(\s*'(ENABLE_[A-Z0-9_]+)'\s*\)/g)].map((m) => m[1]);
}

/** OD-321: slot-aware switches whose unset value is ON in production too. */
export function provenFlags(source) {
  return [...source.matchAll(/provenFlagDefault\(\s*'(ENABLE_[A-Z0-9_]+)'\s*\)/g)].map((m) => m[1]);
}

export function allFlagNames(source, ...envTexts) {
  const names = new Set(source.match(/ENABLE_[A-Z0-9_]+/g) ?? []);
  for (const t of envTexts) for (const k of Object.keys(parseEnv(t))) if (k.startsWith('ENABLE_')) names.add(k);
  return [...names].sort();
}

/** Values as the shell reads them (the wake script sources the file): last key wins, quotes removed, ` # comment` cut. */
export function parseEnv(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (!m) continue;
    const rest = m[2].trim();
    const q = /^(['"])(.*?)\1/.exec(rest);
    out[m[1]] = q ? q[2] : rest.replace(/\s+#.*$/, '').trim();
  }
  return out;
}

/**
 * 'on' | 'off'. Slot-aware flags follow slotAwareFlagDefault (unset = staging ON, prod OFF; true/1/yes/on
 * on; anything else fail-closed off). Every other flag is read in code as the exact string 'true', so only
 * that is on; a flag with no line is off. This script reads the scraper env file only: a value set another
 * way (pm2 ecosystem, process env) is not seen.
 */
export function effective(flag, env, slot, slotAware, proven = new Set()) {
  const raw = env[flag];
  if (proven.has(flag) && raw === undefined) return 'on';
  if (slotAware.has(flag) || proven.has(flag)) {
    if (raw === undefined) return slot === 'staging' ? 'on' : 'off';
    return TRUTHY.has(raw.trim().toLowerCase()) ? 'on' : 'off';
  }
  return raw === 'true' ? 'on' : 'off';
}

export function compareSlots(source, stagingEnvText, prodEnvText) {
  const slotAware = new Set(slotAwareFlags(source));
  const proven = new Set(provenFlags(source));
  const s = parseEnv(stagingEnvText);
  const p = parseEnv(prodEnvText);
  return allFlagNames(source, stagingEnvText, prodEnvText)
    .map((flag) => ({
      flag,
      staging: effective(flag, s, 'staging', slotAware, proven),
      prod: effective(flag, p, 'prod', slotAware, proven),
      slotAware: slotAware.has(flag),
    }))
    .filter((r) => r.staging !== r.prod);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [src, stg, prod, accepted] = process.argv.slice(2);
  if (!src || !stg || !prod) { console.error('usage: effective-flags.mjs <feature-flags.ts> <staging scraper.env> <prod scraper.env> [accepted.json]'); process.exit(2); }
  const diffs = compareSlots(fs.readFileSync(src, 'utf8'), fs.readFileSync(stg, 'utf8'), fs.readFileSync(prod, 'utf8'));
  const ok = new Map((accepted && fs.existsSync(accepted) ? JSON.parse(fs.readFileSync(accepted, 'utf8')) : []).map((e) => [e.flag, e]));
  let bad = 0;
  for (const d of diffs) {
    const a = ok.get(d.flag);
    const tag = a && a.prod === d.prod && a.staging === d.staging ? `ACCEPTED (${a.tracker}: ${a.reason})` : 'NOT_ACCEPTED';
    if (tag === 'NOT_ACCEPTED') bad++;
    console.log(`FLAG_DIFFERS ${d.flag} staging=${d.staging} prod=${d.prod}${d.slotAware ? ' slot-aware-default' : ''} ${tag}`);
  }
  console.log(`EFFECTIVE_FLAG_DIFFERENCES total=${diffs.length} not_accepted=${bad}`);
  process.exit(bad > 0 ? 1 : 0);
}
