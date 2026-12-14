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
const FALSY = new Set(['false', '0', 'no', 'off']);

export function slotAwareFlags(source) {
  return [...source.matchAll(/slotAwareFlagDefault\(\s*'(ENABLE_[A-Z0-9_]+)'\s*\)/g)].map((m) => m[1]);
}

export function allFlagNames(source, ...envTexts) {
  const names = new Set(source.match(/ENABLE_[A-Z0-9_]+/g) ?? []);
  for (const t of envTexts) for (const k of Object.keys(parseEnv(t))) if (k.startsWith('ENABLE_')) names.add(k);
  return [...names].sort();
}

export function parseEnv(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (!m) continue;
    out[m[1]] = m[2].trim().replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

/** 'on' | 'off' | 'unset' (plain flag with no line: the code decides, not this script). */
export function effective(flag, env, slot, slotAware) {
  const raw = env[flag];
  if (slotAware.has(flag)) {
    if (raw === undefined) return slot === 'staging' ? 'on' : 'off';
    const v = raw.trim().toLowerCase();
    return TRUTHY.has(v) ? 'on' : 'off'; // empty and unrecognised are fail-closed false, as in the code
  }
  if (raw === undefined) return 'unset';
  const v = raw.trim().toLowerCase();
  return TRUTHY.has(v) ? 'on' : FALSY.has(v) || v === '' ? 'off' : 'off';
}

export function compareSlots(source, stagingEnvText, prodEnvText) {
  const slotAware = new Set(slotAwareFlags(source));
  const s = parseEnv(stagingEnvText);
  const p = parseEnv(prodEnvText);
  return allFlagNames(source, stagingEnvText, prodEnvText)
    .map((flag) => ({
      flag,
      staging: effective(flag, s, 'staging', slotAware),
      prod: effective(flag, p, 'prod', slotAware),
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
