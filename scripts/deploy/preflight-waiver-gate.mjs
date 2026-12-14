#!/usr/bin/env node
// Decides whether a production dispatch may skip the release pre-flight run (OD-200 follow-up, tracker row B24c).
//
//   preflight-waiver-gate.mjs <full sha> [waiver]     the waiver text arrives in env WAIVER, not as an argument
//
// A waiver is a written reason bound to a tracker row AND to the sha being deployed:
//   <row id>@<first 12 hex of the sha>: <reason, 20+ characters>
// so a reason typed for one release cannot be reused for another, and the red-team can match the row. The old
// shape (any 20 characters) let a typo or a habit skip the pre-flight. The row id "ROLLBACK" (any case) is reserved
// for the outage path of final-review-gate.mjs and is never a waiver row. The runner cannot read the tracker, so
// this proves the shape and the sha, not that the row holds Abhay's word; the daily red-team (item 11) checks that.
// A refusal never echoes the raw input (free text typed on the box that serves production): it prints the length.
// Exit 0 accepted (prints PREFLIGHT_WAIVED), 1 refused (prints PREFLIGHT_WAIVER_REFUSED), 2 bad usage.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const WAIVER = /^([A-Za-z][A-Za-z0-9_-]{0,31})@([0-9a-f]{12}): (.{20,})$/s;

export function checkWaiver(value, sha) {
  const expected = /^[0-9a-f]{40}$/.test(String(sha)) ? sha.slice(0, 12) : '';
  const form = `expected <row id>@${expected || '<12 hex of the sha>'}: <written reason, 20+ chars>`;
  const refuse = (why) => ({ ok: false, reason: `${why} (input length ${String(value ?? '').length}; ${form})` });
  if (!expected) return { ok: false, reason: 'the sha argument is not a full 40-hex commit id' };
  const text = String(value ?? '');
  const m = WAIVER.exec(text);
  if (!m) return refuse('preflight_waiver is not <row id>@<12 lowercase hex>: <reason>');
  const [, row, hex, reason] = m;
  if (hex !== expected) return refuse('the 12 hex in preflight_waiver is not the sha being deployed');
  if (row.toLowerCase() === 'rollback') return refuse('the row id "rollback" is reserved for the final_review outage path, not a waiver row');
  if (reason.trim().length < 20) return refuse('the written reason is shorter than 20 characters');
  if (/^<.*>$/.test(row) || /<[^>]*>/.test(reason)) return refuse('the reason still holds a <placeholder>');
  return { ok: true, row, sha: expected };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const sha = process.argv[2];
  if (sha === undefined) {
    console.error('usage: WAIVER=<text> preflight-waiver-gate.mjs <full sha>');
    process.exit(2);
  }
  const value = process.env.WAIVER ?? '';
  const res = checkWaiver(value, sha);
  if (res.ok) {
    const line = `PREFLIGHT_WAIVED row=${res.row} sha=${sha}`;
    console.log(line);
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
    process.exit(0);
  }
  console.error(`PREFLIGHT_WAIVER_REFUSED ${res.reason}`);
  process.exit(1);
}
