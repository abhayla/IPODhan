#!/usr/bin/env node
// Decides whether a production dispatch names the release review (REL) record for THIS sha (OD-200,
// independent-review.md Enforcement; tracker row E-final-review-input).
//
//   final-review-gate.mjs <final_review> <full sha> <state> <waiver length>
//     <final_review>  the dispatch input: <release row id>@<first 12 hex of the sha>
//     <state>         forward = the served sha was read and this sha is neither it nor an ancestor
//                     unknown = the served sha could not be read (production may be down)
//     <waiver length> LENGTH of the preflight_waiver text (never the text)
//
// What it proves: that the dispatcher named a row and the right sha. It does NOT prove the row holds a GO:
// the runner cannot read the tracker. The daily red-team compares every prod dispatch with the REL records.
// Row id ROLLBACK is the outage path: accepted only when state is unknown and a written waiver of 20+ chars
// came with it. Any other spelling of "rollback" is reserved. A refusal never echoes the raw input (free text
// typed on the box that serves production): it prints the length and the expected form.
// Exit 0 accepted (prints FINAL_REVIEW_ACCEPTED), 1 refused (prints FINAL_REVIEW_REFUSED), 2 bad usage.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const POINTER = /^([A-Za-z][A-Za-z0-9_-]{0,31})@([0-9a-f]{12})$/;

export function checkFinalReview(value, sha, state, waiverLength) {
  const expected = /^[0-9a-f]{40}$/.test(String(sha)) ? sha.slice(0, 12) : '';
  const form = `expected <release row id>@${expected || '<12 hex of the sha>'}`;
  const refuse = (why) => ({ ok: false, reason: `${why} (input length ${String(value ?? '').length}; ${form})` });
  if (!expected) return { ok: false, reason: 'the sha argument is not a full 40-hex commit id' };
  if (state !== 'forward' && state !== 'unknown') return refuse('state must be forward or unknown');
  const m = POINTER.exec(String(value ?? ''));
  if (!m) return refuse('final_review is not <row id>@<12 lowercase hex>');
  const [, row, hex] = m;
  if (hex !== expected) return refuse('the 12 hex in final_review is not the sha being deployed');
  if (row.toLowerCase() === 'rollback') {
    if (row !== 'ROLLBACK') return refuse('the row id "rollback" is reserved; only the exact upper-case ROLLBACK is the outage id');
    if (state !== 'unknown') return refuse('ROLLBACK is only for an outage: the served sha was readable, so use the release row of this sha');
    if (!/^[0-9]+$/.test(String(waiverLength ?? '')) || Number(waiverLength) < 20) {
      return refuse('ROLLBACK needs a written preflight_waiver of 20+ characters in the same dispatch');
    }
    return { ok: true, pointer: value, note: 'ROLLBACK pointer accepted with a written pre-flight waiver (outage path)' };
  }
  return { ok: true, pointer: value, note: 'pointer accepted' };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [value, sha, state, waiverLength] = process.argv.slice(2);
  if (sha === undefined || state === undefined) {
    console.error('usage: final-review-gate.mjs <final_review> <full sha> <forward|unknown> <waiver length>');
    process.exit(2);
  }
  const res = checkFinalReview(value, sha, state, waiverLength);
  if (res.ok) {
    const line = `FINAL_REVIEW_ACCEPTED pointer=${res.pointer} sha=${sha} state=${state} (${res.note})`;
    console.log(line);
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
    process.exit(0);
  }
  console.error(`FINAL_REVIEW_REFUSED ${res.reason}`);
  console.error('The release review (REL, review-release-scope-agent) prints the pointer to pass; a forward release cannot be dispatched without it.');
  process.exit(1);
}
