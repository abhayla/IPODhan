/**
 * Row E-id-doc-no-cin-similar-name: one company's document must not fill another company's page.
 * Every page text here is a real page 1 captured from the stored document.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { verifyDownload, MIN_DOCUMENT_BYTES, type VerifyOptions } from '../../../src/services/document-download-verifier.js';

const fixture = (p: string) => readFileSync(join(__dirname, '../../fixtures', p), 'utf8');
const modern = fixture('chittorgarh-untyped-covers/modern-diagnostic-prospectus.cover.txt');
const modernNoCin = modern.replace(/U85110DL2012PLC234368/g, '');
const lalbaba = fixture('issuer-proof/lalbaba-engineering-ltd-anchor.page1.txt');
const veritas = fixture('issuer-proof/veritas-finance-ltd-anchor.page1.txt');
const carlsberg = fixture('issuer-proof/carlsberg-india-anchor.page1.txt');

const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(MIN_DOCUMENT_BYTES, 0x41)]);
const BSE_URL = 'https://www.bseindia.com/corporates/download/1/anchor.pdf';
const nse = (file: string) => `https://nsearchives.nseindia.com/content/ipo/${file}`;

const accepted = (coverText: string, opts: Omit<VerifyOptions, 'coverText'>, url = BSE_URL) =>
  verifyDownload(PDF, { status: 200, contentType: 'application/pdf', url }, { ...opts, coverText }).ok;

describe('a document not proven to be this IPO is refused', () => {
  it('another company\'s letter that only mentions the stock exchange is not the exchange\'s own', () => {
    const opts = { expectedCompanyName: 'National Stock Exchange of India Limited', expectedCin: 'U67120MH1992PLC069769' };
    expect(accepted(veritas, opts)).toBe(false);
  });

  it('a longer-named company\'s cover does not prove the shorter name (no CIN printed)', () => {
    expect(accepted(modernNoCin, { expectedCompanyName: 'Diagnostic & Research Centre Limited' })).toBe(false);
  });

  it('a different company sharing the first words is refused', () => {
    expect(accepted(modernNoCin, { expectedCompanyName: 'Modern Diagnostic Limited' })).toBe(false);
  });

  it('an exchange archive named for another symbol proves nothing', () => {
    expect(accepted(lalbaba, { expectedCompanyName: 'Lalbaba Engineering Limited', expectedSymbol: 'LALTUBE' }, nse('ANCHOR_LALBABA.zip'))).toBe(false);
  });
});

describe('the right document is still accepted', () => {
  it('by its own CIN, also after an industry-code change', () => {
    expect(accepted(modern, { expectedCompanyName: 'Modern Diagnostic & Research Centre Limited', expectedCin: 'U85110DL2012PLC234368' })).toBe(true);
    expect(accepted(modern, { expectedCompanyName: 'Modern Diagnostic', expectedCin: 'L86900DL2012PLC234368' })).toBe(true);
  });

  it('by the whole printed name when no CIN is printed or stored', () => {
    expect(accepted(modernNoCin, { expectedCompanyName: 'Modern Diagnostic & Research Centre Ltd.' })).toBe(true);
    expect(accepted(carlsberg, { expectedCompanyName: 'Carlsberg India' })).toBe(true);
  });

  it('by the exchange\'s own archive name when the scanned page garbles the company name', () => {
    expect(accepted(lalbaba, { expectedCompanyName: 'Lalbaba Engineering Limited', expectedSymbol: 'LALBABA' }, nse('ANCHOR_LALBABA.zip'))).toBe(true);
    expect(accepted(veritas, { expectedCompanyName: 'Veritas Finance Limited', expectedSymbol: 'VERITASFIN' }, nse('ANCHOR_VERITASFIN.zip'))).toBe(true);
  });
});

describe('the refusal says only what is known', () => {
  const reason = (coverText: string, opts: Omit<VerifyOptions, 'coverText'>) => {
    const v = verifyDownload(PDF, { status: 200, contentType: 'application/pdf', url: BSE_URL }, { ...opts, coverText });
    return v.ok ? v.coverCheck : (v as { reason: string }).reason;
  };
  const shree = { expectedCompanyName: 'Shree Ganesh Foods Limited', expectedCin: 'U15100GJ2015PLC000001' };

  it('another CIN on the page = wrong company', () => {
    expect(reason(modern, shree)).toBe('wrong_company');
  });

  it('our words are there but the name is not printed whole = not proven', () => {
    expect(reason(modernNoCin, { expectedCompanyName: 'Modern Diagnostic Limited' })).toBe('unproven_company');
  });

  it('a scanned page that OCR cannot read is unreadable, never wrong company', () => {
    expect(reason('~~ 12 ~~', { ...shree, coverFromOcr: true, coverOcrUnreadable: true })).toBe('unreadable_cover');
  });

  it('a scanned page when OCR could not run is stored as before', () => {
    expect(reason('', shree)).toBe('skipped_no_text_layer');
  });
});

// Row E-id-doc-name-proof-edges: two ways another company's page still proved ours by name.
describe('a page that prints only another company\'s CIN is not proven by our name', () => {
  // The real Modern Diagnostic cover, read as if it were the document of a company it merely mentions.
  const mentions = `${modern}\nOUR PROMOTER: ACME HOLDINGS LIMITED`;
  const acme = { expectedCompanyName: 'Acme Holdings Limited', expectedCin: 'U74999MH2012PLC111111' };

  it('refuses it', () => {
    expect(accepted(mentions, acme)).toBe(false);
  });

  it('still accepts the name when no CIN is stored for us', () => {
    expect(accepted(mentions, { expectedCompanyName: 'Acme Holdings Limited' })).toBe(true);
  });

  it('still accepts OCR text, where one misread character changes a CIN', () => {
    expect(accepted(mentions, { ...acme, coverFromOcr: true })).toBe(true);
  });

  it('still accepts the exchange archive named for our symbol', () => {
    expect(accepted(mentions, { ...acme, expectedSymbol: 'ACME' }, nse('ANCHOR_ACME.zip'))).toBe(true);
  });
});

describe('a longer name wrapped over two lines does not prove the shorter one', () => {
  const rama = { expectedCompanyName: 'Rama Steel Limited' };
  const page = (head: string) => `${modernNoCin}\n${head}\n`;

  it('refuses a short name line that the next line completes', () => {
    expect(accepted(page('Offer Document.\nShree\nRama Steel Limited'), rama)).toBe(false);
    expect(accepted(page('Offer Document.\nShree Sai\nRama Steel Limited'), rama)).toBe(false);
  });

  it('still accepts a name that starts its own line', () => {
    for (const before of ['Companies Act, 2013', 'Please read the risk factors with care before investing', '1 | P a g e', 'TEAR HERE', 'Application Form', 'Our Promoters.', 'Shree\n']) {
      expect(accepted(page(`${before}\nRama Steel Limited`), rama), before).toBe(true);
    }
  });

  it('still accepts when the name is also printed on its own elsewhere', () => {
    expect(accepted(page('Offer Document.\nShree\nRama Steel Limited\n(Rama Steel Limited)'), rama)).toBe(true);
  });
});
