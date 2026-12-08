// OD-172 (SEBI PR No. 76/2026, F-247): the live half of the no-public-GMP detection.
// Returns a short excerpt around the first GMP mention in a page or API body, or null.
// The explainer page /ipo-gmp is the one place the word may appear and is never scanned.
//
// "GMP" also means Good Manufacturing Practice, a plant certification that company descriptions
// cite. Measured on staging 2026-12-07 in /api/calendar/mainboard and /sme: "a GMP-compliant
// injectable unit", "GMP-certified production", "The facility is GMP, WHO-GMP, FSSC 22000, ISO
// 9001", "IATF 16949:2016, and GMP, demonstrating". So a bare GMP whose neighbourhood names a
// certification, standard or plant is skipped, unless the same neighbourhood carries market
// wording (a rupee figure, premium, listing, subject or kostak). Every gmp* JSON key and any
// "grey market" wording is always a hit.
const GMP_MENTION = /\bgmp\w*|grey[\s_-]?market/gi;
const CONTEXT_CHARS = 40;
const CERTIFICATION_CONTEXT =
  /\b(?:iso|iatf|fssc|haccp|who|usfda|fda|eu|brc|halal|kosher|pic\/s|schedule\s*m|certified|certification|certificate|compliant|compliance|accredited|approved|standards?|norms|guidelines|grade|facility|facilities|plant|unit|manufactur\w*|production|inspection|audit)\b/i;
const MARKET_CONTEXT = /₹|\brs\.?\s*\d|\bpremium\b|\blisting\b|\bsubject\b|\bkostak\b|\bgrey\b/i;

function isManufacturingMention(text, start, word) {
  if (!/^gmp$/i.test(word)) return false;
  const around =
    text.slice(Math.max(0, start - CONTEXT_CHARS), start) + ' ' +
    text.slice(start + word.length, start + word.length + CONTEXT_CHARS);
  return CERTIFICATION_CONTEXT.test(around) && !MARKET_CONTEXT.test(around);
}

export function noPublicGmpHit(text) {
  for (const m of text.matchAll(GMP_MENTION)) {
    if (isManufacturingMention(text, m.index, m[0])) continue;
    const excerpt = text.slice(Math.max(0, m.index - 30), m.index + m[0].length + 30);
    return excerpt.replace(/\s+/g, ' ').trim();
  }
  return null;
}
