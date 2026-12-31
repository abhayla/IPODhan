// Runs one of the TypeScript document readers for run-other-readers.mjs and prints its reading as JSON.
import { readFileSync } from 'node:fs';
import { extractCoverText } from '../../src/services/pdf-cover-text';
import { parseAnchorReport, parsePreambleTotalShares } from '../../src/scrapers/anchor-report-parser';
import { noticePdfText } from '../../src/services/bse-circular-step';
import { readCircular } from '../../src/services/bse-circular-decision';

async function main() {
  const [reader, input] = process.argv.slice(2);
  let out: unknown;
  if (reader === 'cover-text') {
    const r = await extractCoverText(readFileSync(input));
    out = { text: r.usable === true ? r.text : '' };
  } else if (reader === 'anchor') {
    const { pages } = JSON.parse(readFileSync(input, 'utf8')) as { pages: string[] };
    const r = parseAnchorReport(pages);
    const v = r.ok === true ? r.value : null;
    out = {
      investors: v?.rows.length ?? null,
      total_shares: v?.totalShares ?? null,
      bid_price: v?.bidPrice ?? null,
      total_amount: v?.totalAmountRupees ?? null,
      preamble_total_shares: parsePreambleTotalShares(pages.join('\n')),
    };
  } else if (reader === 'notice') {
    const { pdf, title, ipo } = JSON.parse(readFileSync(input, 'utf8'));
    const r = readCircular(title, await noticePdfText(readFileSync(pdf)), ipo);
    out = { status: r.kind === 'status' ? r.status : null };
  } else {
    throw new Error(`unknown reader ${reader}`);
  }
  process.stdout.write(`\n@@RESULT@@${JSON.stringify(out)}\n`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
