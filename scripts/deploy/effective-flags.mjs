#!/usr/bin/env node
// What each site RUNS, switch by switch, so the pre-flight fails when the live site would get a switch nobody
// agreed (requirement 14.11; B8, 14 Dec 2026).
//
// Two processes read switches, each from its own file: web from web.env.local, the scraper from scraper.env.
// A switch with no line is decided by the code (slot-switches.ts, slotAwareFlagDefault), so the names, their
// defaults and the accepted spellings are read from the source, never typed here. A source file that decides
// a switch some other way fails the check until someone teaches the check about it (KNOWN_SWITCH_FILES).
//
//   effective-flags.mjs <repo root> <staging env dir> <prod env dir> [accepted.json]
// Each env dir holds web.env.local and scraper.env. Prints names and on/off (set/unset for a switch that
// carries a mode or number); values are never printed. Exit 1 on a difference not listed in accepted.json
// (flag, staging, prod, reason, tracker) or on an unknown switch file; exit 2 when it cannot judge.
// Not seen: a value set outside these two files (pm2 daemon or shell environment).
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const TRUTHY = new Set(['true', '1', 'yes', 'on']);
const SITES = ['scraper', 'web'];
const ENV_FILE = { web: 'web.env.local', scraper: 'scraper.env' };
const REGISTRY = 'packages/shared/src/utils/slot-switches.ts';
const SWITCH_NAME = /^(?:(?:ENABLE|ENABLED|DISABLE|FEATURE|WRITE_GATE)_[A-Z0-9_]+|[A-Z0-9_]+_(?:ENABLE|ENABLED|DISABLED|ENFORCE|PERCENTAGE|ONLY|MODE))$/;
const NOT_SWITCHES = /^(?:NEXT_|NODE_|DEPLOY_SLOT$|CI$)/;

// Files already allowed to decide by slot or to read a setting by a computed name, with why that is safe.
export const KNOWN_SWITCH_FILES = {
  [REGISTRY]: 'the slot rule itself; its lists are read by this check',
  'scraper/src/config/feature-flags.ts': 'slotAwareFlagDefault and provenFlagDefault, read by this check',
  'packages/shared/src/write-path/door-enforcement.ts': 'reads the WRITE_GATE_ENFORCE_ names, all literal here',
  'packages/shared/src/write-path/new-field-rules.ts': 'reads one literal WRITE_GATE_ENFORCE_ name',
  'web/lib/admin/rank-rules.ts': 'rank rules are editable on live only, by design; no setting switches it',
  'web/lib/admin-accounts/request-origin.ts': 'reads site URLs, not switches',
  'web/lib/alerts/email-alerts.ts': 'checks that SMTP settings are present',
  'scraper/src/index.ts': 'checks that required settings are present',
  'scraper/src/scheduler/on-demand-wake.ts': 'on-demand wake runs on the test site only, by design',
  'scraper/src/services/document-store.ts': 'names the store folder by slot',
  'scraper/src/scripts/backfill-clean-company-names.ts': 'a one-off tool that loads an env file',
};

const OWN_RULE = [
  [/DEPLOY_SLOT[^\n=!]{0,20}[!=]==|switch\s*\([^)\n]*DEPLOY_SLOT/, 'decides by DEPLOY_SLOT'],
  [/\benv\[\s*[A-Za-z_]/, 'reads a setting by a computed name'],
  [/\}\s*=\s*process\.env\b/, 'destructures process.env'],
];

const code = (text) => text.split(/\r?\n/).filter((l) => !/^\s*(\/\/|\/\*|\*)/.test(l)).join('\n');

export function readSources(root) {
  const out = [];
  const walk = (rel) => {
    const abs = path.join(root, rel);
    if (!fs.existsSync(abs)) return;
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      const child = `${rel}/${e.name}`;
      if (e.isDirectory()) {
        if (!/^(node_modules|dist|\..*|tests|__tests__|scripts|public|docs|drizzle|coverage)$/.test(e.name) || child === 'scraper/src/scripts') walk(child);
      } else if (/\.(ts|tsx|js|mjs)$/.test(e.name) && !/\.(test|spec|config)\.|\.d\.ts$/.test(e.name)) {
        out.push({ path: child, text: fs.readFileSync(path.join(root, child), 'utf8') });
      } else if (child === 'web/next.config.mjs') out.push({ path: child, text: fs.readFileSync(path.join(root, child), 'utf8') });
    }
  };
  walk('web');
  walk('scraper/src');
  const packages = path.join(root, 'packages');
  if (fs.existsSync(packages)) for (const p of fs.readdirSync(packages)) walk(`packages/${p}/src`);
  return out;
}

export function unknownSwitchFiles(files) {
  return files.flatMap((f) => {
    if (KNOWN_SWITCH_FILES[f.path]) return [];
    const hit = OWN_RULE.find(([re]) => re.test(code(f.text)));
    return hit ? [{ path: f.path, why: hit[1] }] : [];
  });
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

function listIn(text, constName) {
  const m = new RegExp(`${constName}\\s*=\\s*\\[([\\s\\S]*?)\\]\\s*as const`).exec(text);
  if (!m) throw new Error(`cannot read ${constName} from ${REGISTRY}`);
  return [...code(m[1]).matchAll(/'([A-Z0-9_]+)'/g)].map((x) => x[1]);
}

/** Every switch the code names: where it is read, and how its value is turned into behaviour. */
function readSwitches(files) {
  const registry = files.find((f) => f.path === REGISTRY);
  if (!registry) throw new Error(`${REGISTRY} not found: the check cannot know the slot-decided switches`);
  const decided = new Set(listIn(registry.text, 'SLOT_DECIDED_SWITCHES'));
  const proven = new Set(listIn(registry.text, 'PRODUCTION_PROVEN_SWITCHES'));
  const found = new Map();
  const get = (name) => {
    if (!found.has(name)) found.set(name, { sites: new Set(), reads: new Set(), slot: decided.has(name) });
    return found.get(name);
  };
  for (const name of decided) get(name);
  for (const f of files) {
    if (f.path === REGISTRY) continue;
    const text = code(f.text);
    const sites = f.path.startsWith('web/') ? ['web'] : f.path.startsWith('scraper/') ? ['scraper'] : SITES;
    const note = (name) => {
      if (NOT_SWITCHES.test(name)) return null;
      const s = get(name);
      for (const site of sites) s.sites.add(site);
      return s;
    };
    for (const m of text.matchAll(/\b(slotAwareFlagDefault|provenFlagDefault|slotAwareSwitch)\(\s*'([A-Z0-9_]+)'/g)) {
      const s = note(m[2]);
      if (!s) continue;
      s.slot = true;
      if (m[1] === 'provenFlagDefault') proven.add(m[2]);
    }
    for (const m of text.matchAll(/\benv(?:\.|\[')([A-Z][A-Z0-9_]+)(?:'\])?/g)) {
      const after = text.slice(m.index + m[0].length, m.index + m[0].length + 60);
      const read = /^\s*[!=]==\s*'true'/.test(after) ? 'true'
        : /^(\?\.trim\(\))?(\??\.toLowerCase\(\))?\s*!==\s*'false'/.test(after) ? 'unless-false'
        : /^\s*!==\s*'1'/.test(after) ? 'unless-1'
        : 'value';
      if (!SWITCH_NAME.test(m[1]) && read !== 'true' && read !== 'unless-false') continue;
      note(m[1])?.reads.add(read);
    }
    for (const m of text.matchAll(/['"`]([A-Z][A-Z0-9_]+)['"`]/g)) if (SWITCH_NAME.test(m[1])) note(m[1]);
    for (const m of text.matchAll(/\b((?:ENABLE|WRITE_GATE)_[A-Z0-9_]*[A-Z0-9])\b/g)) note(m[1]);
  }
  return { found, proven };
}

function state(name, sw, raw, slot, proven) {
  if (sw.slot || proven.has(name)) {
    if (raw === undefined) return slot === 'staging' || proven.has(name) ? 'on' : 'off';
    return TRUTHY.has(raw.trim().toLowerCase()) ? 'on' : 'off';
  }
  const [read, ...more] = [...sw.reads];
  const kind = more.length ? 'value' : read ?? (name.startsWith('ENABLE_') ? 'true' : 'value');
  if (kind === 'true') return raw === 'true' ? 'on' : 'off';
  if (kind === 'unless-false') return raw?.trim().toLowerCase() === 'false' ? 'off' : 'on';
  if (kind === 'unless-1') return raw === '1' ? 'off' : 'on';
  return raw === undefined || raw === '' ? 'unset' : 'set';
}

/**
 * sha256 of the lines in the two env files that set a switch this check would compare, for slot-fingerprint.sh:
 * one definition of "switch", so a change to any of them voids a pre-flight pass. Values are never printed.
 */
export function switchHash(files, env) {
  const { found } = readSwitches(files);
  const hash = createHash('sha256');
  for (const site of SITES) {
    const set = parseEnv(env[site]);
    for (const name of Object.keys(set).sort()) {
      if (found.has(name) || (SWITCH_NAME.test(name) && !NOT_SWITCHES.test(name))) hash.update(`${site} ${name}=${set[name]}\n`);
    }
  }
  return hash.digest('hex');
}

/** `env` = { staging: { web, scraper }, prod: { web, scraper } }, each the text of that env file. */
export function compareSites(files, env) {
  const { found, proven } = readSwitches(files);
  const parsed = Object.fromEntries(['staging', 'prod'].map((slot) => [slot, { web: parseEnv(env[slot].web), scraper: parseEnv(env[slot].scraper) }]));
  // A setting on a server that no code names still counts: it is reported for the file it sits in.
  for (const slot of Object.values(parsed)) {
    for (const site of SITES) {
      for (const name of Object.keys(slot[site])) {
        if (!SWITCH_NAME.test(name) || NOT_SWITCHES.test(name)) continue;
        if (!found.has(name)) found.set(name, { sites: new Set(), reads: new Set(), slot: false });
        found.get(name).sites.add(site);
      }
    }
  }
  const out = [];
  for (const name of [...found.keys()].sort()) {
    const sw = found.get(name);
    for (const site of SITES) {
      // Listed in the slot rule but read nowhere we can see: judge both processes rather than neither.
      if (sw.sites.size && !sw.sites.has(site)) continue;
      const s = parsed.staging[site][name];
      const p = parsed.prod[site][name];
      const staging = state(name, sw, s, 'staging', proven);
      const prod = state(name, sw, p, 'prod', proven);
      const differs = staging !== prod || (staging === 'set' && s !== p);
      if (!differs) continue;
      const same = out.find((d) => d.flag === name && d.staging === staging && d.prod === prod);
      if (same) same.sites.push(site);
      else out.push({ flag: name, staging, prod, sites: [site], slotAware: sw.slot });
    }
  }
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const readEnv = (dir) => Object.fromEntries(SITES.map((site) => [site, fs.readFileSync(path.join(dir, ENV_FILE[site]), 'utf8')]));
  if (process.argv[2] === '--switch-hash') {
    try {
      console.log(switchHash(readSources(process.argv[3]), readEnv(process.argv[4])));
    } catch (e) {
      console.error(`SWITCH_CHECK_CANNOT_RUN ${e.message}`);
      process.exit(2);
    }
    process.exit(0);
  }
  const [root, stg, prod, accepted] = process.argv.slice(2);
  if (!root || !stg || !prod) { console.error('usage: effective-flags.mjs <repo root> <staging env dir> <prod env dir> [accepted.json]'); process.exit(2); }
  let diffs, unknown;
  try {
    const files = readSources(root);
    diffs = compareSites(files, { staging: readEnv(stg), prod: readEnv(prod) });
    unknown = unknownSwitchFiles(files);
  } catch (e) {
    console.error(`SWITCH_CHECK_CANNOT_RUN ${e.message}`);
    process.exit(2);
  }
  const list = accepted && fs.existsSync(accepted) ? JSON.parse(fs.readFileSync(accepted, 'utf8')) : [];
  let bad = 0;
  for (const d of diffs) {
    const a = list.find((e) => e.flag === d.flag && e.prod === d.prod && e.staging === d.staging);
    if (!a) bad++;
    console.log(`FLAG_DIFFERS ${d.flag} staging=${d.staging} prod=${d.prod} site=${d.sites.join(',')}${d.slotAware ? ' slot-aware-default' : ''} ${a ? `ACCEPTED (${a.tracker}: ${a.reason})` : 'NOT_ACCEPTED'}`);
  }
  for (const u of unknown) console.log(`UNKNOWN_SWITCH_FILE ${u.path} (${u.why}): teach scripts/deploy/effective-flags.mjs what it switches, or add it to KNOWN_SWITCH_FILES with the reason`);
  console.log(`EFFECTIVE_FLAG_DIFFERENCES total=${diffs.length} not_accepted=${bad} unknown_switch_files=${unknown.length}`);
  process.exit(bad > 0 || unknown.length > 0 ? 1 : 0);
}
