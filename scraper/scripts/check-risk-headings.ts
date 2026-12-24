/**
 * Row E-risk-factor-wrong-text: lists every risk factor that is not a risk heading. READ-ONLY, no database.
 *
 *   npx tsx scripts/check-risk-headings.ts --site https://ipodhan.com [--dump <file.json>]
 *   npx tsx scripts/check-risk-headings.ts --headings <file.json>   # { "<name>": ["heading", ...] }
 *
 * The rule is `isRiskHeading`, the one the writer and the page use. Exit 1 when any entry fails it.
 */
import '../../scripts/lib/alias-preflight-auto.mjs';
import fs from 'node:fs';
import { isRiskHeading } from '@ipodhan/shared/utils/risk-factor-heading-key';

const flag = (name: string): string | undefined => {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : undefined;
};

/** The risk factor list a page was rendered with, read from its server-component payload. */
export function headingsFromPage(html: string): string[] {
  let payload = '';
  for (const m of html.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)) payload += JSON.parse(m[1]) as string;
  const headings: string[] = [];
  for (const m of payload.matchAll(/"seq":\d+,"heading":("(?:[^"\\]|\\.)*")/g)) headings.push(JSON.parse(m[1]) as string);
  return headings;
}

async function fromSite(site: string): Promise<Record<string, string[]>> {
  const sitemap = await (await fetch(`${site}/sitemap.xml`)).text();
  const urls = [...new Set([...sitemap.matchAll(/<loc>([^<]*\/ipos\/[a-z0-9-]+)<\/loc>/g)].map((m) => m[1]))];
  const lists: Record<string, string[]> = {};
  let failed = 0;
  for (const url of urls) {
    const res = await fetch(url);
    if (res.ok) lists[url.split('/').pop() as string] = headingsFromPage(await res.text());
    else {
      failed += 1;
      console.log(`UNREAD ${res.status} ${url}`);
    }
    await new Promise((done) => setTimeout(done, 500));
  }
  console.log(`pages in sitemap ${urls.length}, unread ${failed}`);
  return lists;
}

async function main(): Promise<number> {
  const site = flag('--site');
  const file = flag('--headings');
  if (!site && !file) {
    console.error('check-risk-headings: give --site <url> or --headings <file.json>');
    return 2;
  }
  const lists = site ? await fromSite(site) : (JSON.parse(fs.readFileSync(file as string, 'utf8')) as Record<string, string[]>);
  const dump = flag('--dump');
  if (dump) fs.writeFileSync(dump, JSON.stringify(lists));
  let entries = 0;
  let wrong = 0;
  const wrongPages: string[] = [];
  const withList = Object.entries(lists).filter(([, headings]) => headings.length > 0);
  for (const [name, headings] of withList) {
    const bad = headings.filter((heading) => !isRiskHeading(heading));
    entries += headings.length;
    wrong += bad.length;
    if (bad.length > 0) wrongPages.push(`${name} ${bad.length}/${headings.length}`);
    for (const heading of bad) console.log(`WRONG ${name}: ${heading.slice(0, 140)}`);
  }
  console.log(`lists ${withList.length}, entries ${entries}, wrong entries ${wrong}, lists with a wrong entry ${wrongPages.length}`);
  for (const page of wrongPages) console.log(`PAGE ${page}`);
  return wrong > 0 ? 1 : 0;
}

process.exitCode = await main();
