// A37: the live half of the "list pages ship their content in the first HTML" detection.
// A pending Suspense boundary in the first response (`<!--$?-->` + `<template id="B:n">`) means the server
// sent a fallback skeleton and the real content later in a hidden chunk; a bare "Loading..." div is the
// older form of the same defect (T-473, /history).
export const FIRST_HTML_ROUTES = [
  '/',
  '/mainboard-ipo-listings',
  '/sme-ipo-listings',
  '/fpo-listings',
  '/mainboard-ipo-calendar',
  '/sme-ipo-calendar',
  '/mainboard-ipo-performance-tracker',
  '/sme-ipo-performance-tracker',
  '/rights-issues',
  '/ofs',
  '/ncd',
  '/history',
  '/mainboard-ipos',
  '/sme-ipos',
  '/dashboard',
  '/mainboard-ipo-prospectus',
  '/sme-ipo-prospectus',
  '/tools/compare',
];

const PENDING_BOUNDARY = /<!--\$\?-->/g;
const LOADING_DIV = /<div[^>]*>\s*Loading\.\.\.\s*<\/div>/i;

// Returns null when the first HTML is clean, else a short reason naming what was found.
export function firstHtmlPendingHit(html) {
  const text = html || '';
  const pending = (text.match(PENDING_BOUNDARY) || []).length;
  if (pending > 0) return `${pending} pending Suspense boundar${pending === 1 ? 'y' : 'ies'} (skeleton sent first)`;
  if (LOADING_DIV.test(text)) return 'a "Loading..." placeholder div';
  return null;
}
