#!/usr/bin/env node
// E-c21: re-reads SEBI's two bank registers into scraper/src/services/registered-issue-banks.json, the list the bank
// name rule accepts. Run by hand when the nightly check lists a refused name that is a real bank, then commit the diff.
// Hand-kept "printedForms" are never touched.
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const FILE = new URL('../scraper/src/services/registered-issue-banks.json', import.meta.url);
const BASE = 'https://www.sebi.gov.in/sebiweb';
const PAGE_SIZE = 25;

const clean = (s) => s.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();

export const parseBankerCards = (html) =>
  [...html.matchAll(/<span>Name<\/span>\s*<\/div>\s*<div[^>]*>\s*<span>(.*?)<\/span>/gs)].map((m) => clean(m[1]));

export const parseIssuerBankTable = (html) =>
  [...html.matchAll(/<tr[^>]*>\s*<td[^>]*>.*?<\/td>\s*<td[^>]*>(.*?)<\/td>/gs)].map((m) => clean(m[1])).filter(Boolean);

/** Pure. SEBI registers change by a bank or two; a list that shrank by more than a tenth is a failed read. */
export function mergeRegister(stored, bankers, issuers) {
  const next = { ...stored };
  for (const [key, names] of [['bankersToAnIssue', bankers], ['upiIssuerBanks', issuers]]) {
    if (names.length < stored[key].names.length * 0.9) throw new Error(`${key}: read ${names.length} names, stored ${stored[key].names.length}; not replaced`);
    next[key] = { ...stored[key], names };
  }
  return next;
}

async function readAll(intmId, parse) {
  const headers = { 'User-Agent': 'Mozilla/5.0', Referer: 'https://www.sebi.gov.in/' };
  const get = async (url, init = {}) => {
    const res = await fetch(url, { ...init, headers: { ...headers, ...init.headers } });
    if (!res.ok) throw new Error(`${url} answered ${res.status}`);
    return { html: await res.text(), cookie: res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ') };
  };
  const first = await get(`${BASE}/other/OtherAction.do?doRecognisedFpi=yes&intmId=${intmId}`);
  const names = parse(first.html);
  const total = Number(/of\s+(\d+)\s+records/.exec(first.html)?.[1] ?? 0);
  for (let page = 1; page * PAGE_SIZE < total; page += 1) {
    const body = new URLSearchParams({ nextValue: String(page), next: 'n', intmId: String(intmId), doDirect: String(page), contPer: '', name: '', regNo: '', email: '', location: '', exchange: '', affiliate: '', alp: '', intmIds: '' });
    const { html } = await get(`${BASE}/ajax/other/getintmfpiinfo.jsp`, { method: 'POST', body, headers: { cookie: first.cookie } });
    names.push(...parse(html));
  }
  if (total === 0 || names.length !== total) throw new Error(`intmId=${intmId}: read ${names.length} of ${total} records`);
  return names;
}

async function main() {
  const stored = JSON.parse(readFileSync(FILE, 'utf8'));
  const next = mergeRegister(stored, await readAll(5, parseBankerCards), await readAll(40, parseIssuerBankTable));
  writeFileSync(FILE, `${JSON.stringify(next, null, 1)}\n`);
  for (const key of ['bankersToAnIssue', 'upiIssuerBanks']) console.log(`${key}: ${stored[key].names.length} -> ${next[key].names.length}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((e) => {
    console.error(`refresh-issue-bank-register: ${e.message}${e.cause?.message ? ` (${e.cause.message})` : ''}`);
    process.exitCode = 1;
  });
}
