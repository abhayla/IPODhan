// OD-172 (SEBI PR No. 76/2026, F-247): the live half of the no-public-GMP detection.
// Returns a short excerpt around the first GMP mention in a page or API body, or null.
// The explainer page /ipo-gmp is the one place the word may appear and is never scanned.
export function noPublicGmpHit(text) {
  const m = /.{0,30}(?:\bgmp|grey[\s_-]?market).{0,30}/i.exec(text);
  return m ? m[0].replace(/\s+/g, ' ').trim() : null;
}
