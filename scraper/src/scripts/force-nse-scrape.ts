/**
 * Force NSE scraping using direct fetch (bypassing complex cookie logic)
 */

import dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
dotenv.config({ path: join(__dirname, '../../.env') });

import { db, getRedisClient, resolveIpoRow } from '@ipodhan/shared';
import { IPORepository } from '@ipodhan/shared';
import { upsertIPO, normalizeCompanyNameForMatching } from '../services/data-persister.js';
import { withWebRead } from '../services/write-source-claims.js';
import { generateSlug, type ScrapedIPO } from '../utils/validators.js';
import { parseNSEDate } from '../scrapers/nse-api-client.js';

const BASE_URL = 'https://www.nseindia.com';

async function scrapeNSEDirect() {
  console.log('\n=== FORCE NSE SCRAPING ===\n');

  try {
    // Step 1: Visit homepage to get cookies
    console.log('1. Visiting NSE homepage to get session cookies...');
    const homeResponse = await fetch(BASE_URL, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      }
    });

    const cookies = homeResponse.headers.getSetCookie?.().map(c => c.split(';')[0]).join('; ') || '';
    console.log(`   Got ${cookies.split(';').length} cookies\n`);

    // Step 2: Fetch IPO list
    console.log('2. Fetching IPO list from API...');
    const apiResponse = await fetch(BASE_URL + '/api/all-upcoming-issues?category=ipo', {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Accept': 'application/json',
        'Referer': 'https://www.nseindia.com/market-data/all-upcoming-issues-ipo',
        ...(cookies && { 'Cookie': cookies })
      }
    });

    if (!apiResponse.ok) {
      throw new Error(`API returned ${apiResponse.status}`);
    }

    const ipos = await apiResponse.json();
    console.log(`   Found ${ipos.length} IPOs\n`);

    // Step 3: Transform and save
    console.log('3. Transforming and saving to database...\n');

    const redis = getRedisClient();
    const ipoRepository = new IPORepository(db, redis);
    let successCount = 0;
    let failCount = 0;

    for (const item of ipos) {
      try {
        // Parse dates — reuse the shared TZ-invariant parser (T-327, round-7
        // P1-1); NEVER a local `new Date(dateStr).toISOString()` lambda.
        const parseDate = parseNSEDate;

        // Parse price range. T-308 (round-6 P1, 3rd occurrence of this
        // class): this script calls upsertIPO() directly, so a lone
        // single price is NOT a real book-built band -- writing it into
        // both min and max would silently collapse a previously-published
        // band. Return undefined (not a collapsed single value) so it is
        // omitted from the payload and consolidation treats it as "no
        // update" instead of overwriting a real stored band.
        const parsePrice = (priceStr: string) => {
          const match = priceStr.match(/(\d+)\s*to\s*(\d+)/);
          if (match) {
            return { min: parseInt(match[1]), max: parseInt(match[2]) };
          }
          return { min: undefined, max: undefined };
        };

        const prices = parsePrice(item.issuePrice || '0');

        const ipo: ScrapedIPO = {
          companyName: item.companyName,
          issueSize: parseFloat(item.issueSize) || 0,
          priceRangeMin: prices.min,
          priceRangeMax: prices.max,
          openDate: parseDate(item.issueStartDate),
          closeDate: parseDate(item.issueEndDate),
          listingDate: undefined,
          listingExchange: 'NSE',
          category: item.series === 'SME' ? 'SME' : (item.series === 'NCD' ? 'NCD' : 'MAINBOARD'),
          sector: undefined, // never write '' — plants a blank that blocks real backfills
          status: item.status === 'Active' ? 'OPEN' : (item.status === 'Closed' ? 'CLOSED' : 'UPCOMING'),
          lotSize: 1, // Default
          faceValue: undefined, // never fabricate a face value (W-02)
          symbol: item.symbol
        };

        // T-318 (Phase-1 completion): resolve identity ONCE here instead of
        // letting upsertIPO re-resolve independently (one of the 6 direct
        // callers named in review-round2 P1-2/C2).
        const preResolvedIPO = await resolveIpoRow(ipoRepository, {
          companyName: ipo.companyName,
          normalizedName: normalizeCompanyNameForMatching(ipo.companyName),
          slug: generateSlug(ipo.companyName),
          symbol: ipo.symbol,
        });
        const ipoId = await withWebRead(BASE_URL, () => upsertIPO(ipoRepository, ipo, 'NSE', preResolvedIPO));
        console.log(`✅ ${ipo.companyName}`);
        successCount++;
      } catch (error) {
        console.log(`❌ ${item.companyName}: ${error instanceof Error ? error.message : String(error)}`);
        failCount++;
      }
    }

    console.log(`\n=== RESULTS ===`);
    console.log(`✅ Success: ${successCount}/${ipos.length}`);
    console.log(`❌ Failed: ${failCount}/${ipos.length}`);
    console.log(`📊 Success Rate: ${((successCount / ipos.length) * 100).toFixed(1)}%`);

  } catch (error) {
    console.error('Error:', error);
    process.exit(1);
  } finally {
    process.exit(0);
  }
}

scrapeNSEDirect();
