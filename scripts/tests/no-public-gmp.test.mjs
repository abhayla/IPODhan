import { test } from 'node:test';
import assert from 'node:assert/strict';
import { noPublicGmpHit } from '../lib/no-public-gmp.mjs';

test('finds GMP in page text, JSON keys and grey-market wording', () => {
  assert.match(noPublicGmpHit('<td>GMP</td><td>₹42</td>'), /GMP/);
  assert.match(noPublicGmpHit('{"slug":"x","gmpPrice":42}'), /gmpPrice/);
  assert.match(noPublicGmpHit('the grey market premium is'), /grey market/);
  assert.match(noPublicGmpHit('Grey-Market'), /Grey-Market/);
});

test('clean bodies and words merely containing the letters pass', () => {
  assert.equal(noPublicGmpHit('<h1>Subscription 12.4x</h1>'), null);
  assert.equal(noPublicGmpHit('{"subscriptionTotal":3.1,"slug":"abgmpx"}'), null);
  assert.equal(noPublicGmpHit(''), null);
});

// Measured on staging 2026-12-07: company descriptions in /api/calendar/mainboard and /sme use GMP
// for Good Manufacturing Practice ("a GMP-compliant injectable unit", "GMP-certified production").
// That is a plant certification, not a grey market premium, and must not fail the release.
test('Good Manufacturing Practice wording is not a grey market premium', () => {
  assert.equal(noPublicGmpHit('Telangana, comprising a GMP-compliant injectable unit, a'), null);
  assert.equal(noPublicGmpHit('Centralized GMP-certified production of Ayurvedic'), null);
  assert.equal(noPublicGmpHit('a WHO-GMP certified plant'), null);
  assert.equal(noPublicGmpHit('EU GMP approved facility and cGMP norms'), null);
  assert.equal(noPublicGmpHit('meets GMP standards and GMP guidelines'), null);
  // /api/calendar/sme, staging 2026-12-07: GMP listed among other certifications.
  assert.equal(noPublicGmpHit('control systems. The facility is GMP, WHO-GMP, FSSC 22000, ISO 9001 certified'), null);
  assert.equal(noPublicGmpHit('ISO 9001:2015, ISO 14001:2015, IATF 16949:2016, and GMP, demonstrating our commitment'), null);
});

test('a manufacturing mention does not hide a real GMP figure elsewhere in the body', () => {
  assert.match(noPublicGmpHit('IPO GMP today ₹42 premium'), /GMP/);
  assert.match(noPublicGmpHit('<span>GMP</span>'), /GMP/);
  assert.match(noPublicGmpHit('a GMP-certified plant ... <td>GMP</td><td>₹42</td>') ?? '', /GMP/);
  assert.match(noPublicGmpHit('{"about":"WHO-GMP plant","gmpPrice":42}'), /gmpPrice/);
  assert.match(noPublicGmpHit('GMP-certified unit; grey market premium 30%'), /grey market/);
});
