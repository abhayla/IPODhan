import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const plugin = join(dirname(fileURLToPath(import.meta.url)), '../claude-plugins/start-gate');
const script = join(plugin, 'scripts/start_gate.py');
const SID = '01COORD';
const START = 'mcp__hearthbot__start_thread';
const MSG = 'mcp__hearthbot__message_thread';
// approved words of D170 (tracker designlog/D170, 26 Dec 2026)
const D170 = 'one fix starts now, a guard so a one-day exchange bidding window never replaces a longer window printed in the final prospectus or advert, for every IPO';
const ON = { enabled: true, tracker: 'trk-1', exceptions: { D170: { rows: ['E-utazzo-dates-conflict'], words: D170 } } };
const hoursAgo = (h) => new Date(Date.now() - h * 3600_000).toISOString();
const FRESH = () => ({ generated_at: hoursAgo(1), reviewed_waiting: 2, release_script_proven: true, rows: ['E-x', 'E-utazzo-dates-conflict'] });

function project({ settings = ON, facts = FRESH() } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'gate-'));
  if (settings) writeFileSync(join(root, 'gate.json'), typeof settings === 'string' ? settings : JSON.stringify(settings));
  if (facts) writeFileSync(join(root, 'facts.json'), typeof facts === 'string' ? facts : JSON.stringify(facts));
  const run = (mode, event) => {
    const r = spawnSync('python3', [script, mode], {
      input: typeof event === 'string' ? event : JSON.stringify(event),
      env: { PATH: process.env.PATH, START_GATE_ROOT: root, CLAUDE_CODE_REMOTE_SESSION_ID: `cse_${SID}` },
      encoding: 'utf8',
    });
    const out = r.stdout.startsWith('{') ? JSON.parse(r.stdout) : null;
    const hso = out?.hookSpecificOutput;
    return { ...r, out, denied: hso?.permissionDecision === 'deny', why: hso?.permissionDecisionReason ?? '', note: hso?.additionalContext ?? '' };
  };
  const start = (brief, title = 'T') => run('pre', { tool_name: START, tool_input: { title, brief } });
  const msg = (text) => run('pre', { tool_name: MSG, tool_input: { thread_id: 'cmsg_1', text } });
  const log = () => (existsSync(join(root, 'log.jsonl'))
    ? readFileSync(join(root, 'log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  return { root, run, start, msg, log };
}
const fix = 'GATE kind=new-fix rule=module3 row=E-x\nFix the blank lot size.';

test('off without a settings file or when switched off; a test session is still guarded', () => {
  for (const settings of [null, { ...ON, enabled: false }]) {
    const p = project({ settings });
    assert.equal(p.start('Start a new page fix now').stdout, '');
    assert.deepEqual(p.log(), []);
  }
  const t = project({ settings: { ...ON, enabled: false, test_sessions: [`session_${SID}`] } });
  assert.equal(t.start('Start a new page fix now').denied, true);
});

test('other tools are never touched', () => {
  const p = project();
  assert.equal(p.run('pre', { tool_name: 'mcp__hearthbot__post_message', tool_input: { text: 'x' } }).stdout, '');
  assert.equal(p.run('pre', { tool_name: 'Bash', tool_input: { command: 'ls' } }).stdout, '');
});

test('a brief without a GATE line, a known rule and a known row is refused; a complete one passes', () => {
  const p = project();
  for (const [brief, word] of [
    ['Fix the blank lot size.', /GATE line/],
    ['GATE kind=new-fix row=E-x', /rule=/],
    ['GATE kind=new-fix rule=because-i-said row=E-x', /rule=/],
    ['GATE kind=new-fix rule=module3', /row=/],
    ['GATE kind=new-fix rule=module3 row=E-nope', /db_get/],
    ['GATE kind=shiny rule=module3 row=E-x', /kind=/],
  ]) {
    const r = p.start(brief);
    assert.equal(r.denied, true, brief);
    assert.match(r.why, word, brief);
  }
  assert.equal(p.start(fix).denied, false);
  for (const kind of ['process', 'spec', 'measure']) {
    assert.equal(p.start(`GATE kind=${kind} rule=delivery row=E-x`).denied, false, kind);
  }
});

test('a row the coordinator has just read or written is known without new facts', () => {
  const p = project();
  const post = (tool_name, tool_input, tool_response) => p.run('post', { tool_name, tool_input, tool_response });
  const brief = (row) => `GATE kind=process rule=delivery row=${row}`;
  post('mcp__claude-artifacts__db_get', { slug: 'trk-1', path: 'issues/E-gone' }, [{ type: 'text', text: '{"exists":false}' }]);
  post('mcp__claude-artifacts__db_get', { slug: 'other', path: 'issues/E-other' }, { exists: true });
  assert.equal(p.start(brief('E-gone')).denied, true);
  assert.equal(p.start(brief('E-other')).denied, true);
  post('mcp__claude-artifacts__db_get', { slug: 'trk-1', path: 'issues/E-read' }, [{ type: 'text', text: '{"exists":true}' }]);
  post('mcp__claude-artifacts__db_write', { slug: 'trk-1', ops: [{ op: 'set', path: 'issues/E-made' }] }, { results: [{ version: 1 }] });
  assert.equal(p.start(brief('E-read')).denied, false);
  assert.equal(p.start(brief('E-made')).denied, false);
});

test("today's case: a new page fix is refused while the release script is unproven or more than six wait", () => {
  const unproven = project({ facts: { ...FRESH(), release_script_proven: false } });
  assert.match(unproven.start(fix).why, /release script/);
  assert.match(project({ facts: { ...FRESH(), reviewed_waiting: 7 } }).start(fix).why, /7 reviewed fixes/);
  assert.equal(project({ facts: { ...FRESH(), reviewed_waiting: 6 } }).start(fix).denied, false);
  assert.equal(unproven.start('GATE kind=process rule=delivery row=E-x').denied, false);
});

test('missing, stale or broken facts never let a new page fix through', () => {
  for (const facts of [null, 'not json', { ...FRESH(), generated_at: hoursAgo(11) }, { generated_at: hoursAgo(1) },
    { ...FRESH(), reviewed_waiting: '2' }, { ...FRESH(), release_script_proven: 'yes' }, { ...FRESH(), generated_at: hoursAgo(-2) }]) {
    const p = project({ facts });
    p.run('post', { tool_name: 'mcp__claude-artifacts__db_get', tool_input: { slug: 'trk-1', path: 'issues/E-x' }, tool_response: { exists: true } });
    const r = p.start(fix);
    assert.equal(r.denied, true, JSON.stringify(facts));
    assert.match(r.why, /facts/);
  }
});

test('wrong live value, release and handover are never blocked by facts or an unrecorded row', () => {
  const p = project({ facts: null });
  const twinkle = 'GATE kind=wrong-value rule=wrong-value row=E-twinkle page=https://ipodhan.com/ipos/twinkle-papers proof="page says Listed; NSE shows the issue withdrawn"';
  const r = p.start(twinkle);
  assert.equal(r.denied, false);
  assert.match(r.note, /E-twinkle/);
  assert.equal(p.start('GATE kind=release rule=delivery row=C40').denied, false);
  assert.equal(p.msg('GATE kind=handover row=C40\nTake over branch claude/x, extend nothing.').denied, false);
  assert.equal(p.msg('HANDOVER: branch claude/x at abc123, next step one line.').denied, false);
  assert.equal(p.start('HANDOVER: from the old thread, row=E-x, branch claude/x.').denied, false);
  assert.match(p.start('HANDOVER: from the old thread, branch claude/x.').why, /must name its row/);
});

test('a wrong live value needs its page and its proof', () => {
  const p = project();
  const head = 'GATE kind=wrong-value rule=wrong-value row=E-x';
  assert.match(p.start(head).why, /page=/);
  assert.match(p.start(`${head} page=https://example.com/a proof="NSE shows another date"`).why, /page=/);
  assert.match(p.start(`${head} page=https://ipodhan.com/ipos/a`).why, /proof=/);
});

test('answers, status and handover messages pass; an untagged instruction does not', () => {
  const p = project({ facts: null });
  for (const ok of ['ANSWER: the sha is abc123.', 'STATUS: release is live.', 'INFO: CI is red on main.', 'GATE kind=info\nThe row is E-x.']) {
    assert.equal(p.msg(ok).denied, false, ok);
  }
  assert.match(p.msg('Please build the guard for Oswal too.').why, /ANSWER:/);
  assert.equal(p.msg('ANSWER: yes. Also fix the Oswal page.').denied, true);
  assert.equal(p.start('ANSWER: start a new fix').denied, true, 'a new thread is never an answer');
  assert.equal(p.start('GATE kind=info\nBuild it').denied, true);
});

test('continuing a running fix passes; widening it does not', () => {
  const p = project({ facts: null, settings: ON });
  p.run('post', { tool_name: 'mcp__claude-artifacts__db_get', tool_input: { slug: 'trk-1', path: 'issues/E-x' }, tool_response: { exists: true } });
  const head = 'GATE kind=continue rule=four-fixes row=E-x\n';
  assert.equal(p.msg(`${head}The review found one blocker, fix it.`).denied, false);
  assert.match(p.msg(`${head}Widen the guard to all postponed IPOs.`).why, /widens/);
  assert.equal(p.start(`${head}Carry on.`).denied, true, 'a new thread cannot be a continuation');
});

test("today's case: the Utazzo guard passes as approved (D170) and is refused when widened", () => {
  const p = project({ facts: { ...FRESH(), release_script_proven: false } });
  const head = 'GATE kind=new-fix rule=delivery-first row=E-utazzo-dates-conflict except=D170\n';
  const ok = p.start(`${head}Build the guard: a one-day exchange window never replaces a longer window, for every IPO.`);
  assert.equal(ok.denied, false);
  assert.match(ok.note, /one-day exchange bidding window/);
  const wide = p.msg(`${head}Widen the guard to all postponed IPOs.`);
  assert.equal(wide.denied, true);
  assert.match(wide.why, /one-day exchange bidding window/);
  assert.equal(p.start(`${head}Apply the guard to all postponed IPOs.`).denied, true);
  assert.match(p.start(head.replace('D170', 'D999')).why, /D999/);
  assert.match(p.start(head.replace('E-utazzo-dates-conflict', 'E-x')).why, /E-utazzo-dates-conflict/);
});

test('every pass and refusal is logged', () => {
  const p = project();
  p.start(fix, 'Fix lot size');
  p.msg('do it');
  const [a, b] = p.log();
  assert.deepEqual([a.decision, a.kind, a.row, a.rule, a.session, a.tool], ['pass', 'new-fix', 'E-x', 'module3', SID, 'start_thread']);
  assert.match(a.text, /blank lot size/);
  assert.match(a.at, /\+05:30$/);
  assert.deepEqual([b.decision, b.thread_id], ['refuse', 'cmsg_1']);
});

test('its own faults never block, and are recorded', () => {
  assert.equal(project().run('pre', 'not json').denied, false);
  const p = project({ settings: 'not json' });
  const r = p.start('anything');
  assert.equal(r.denied, false);
  assert.match(readFileSync(join(p.root, 'errors.log'), 'utf8'), /gate\.json/);
});

test('the plugin declares hooks on the two thread tools and the tracker calls', () => {
  const hooks = JSON.parse(readFileSync(join(plugin, 'hooks/hooks.json'), 'utf8')).hooks;
  const pre = new RegExp(hooks.PreToolUse[0].matcher);
  assert.ok(pre.test(START) && pre.test(MSG) && !pre.test('mcp__hearthbot__post_message'));
  const post = new RegExp(hooks.PostToolUse[0].matcher);
  assert.ok(post.test('mcp__claude-artifacts__db_get') && post.test('mcp__claude-artifacts__db_write'));
  assert.equal(JSON.parse(readFileSync(join(plugin, '.claude-plugin/plugin.json'), 'utf8')).name, 'start-gate');
});

test('review SG-1: leaving except= out does not escape an exception or a scope check', () => {
  const p = project();
  const wide = 'Apply the guard to all postponed IPOs.';
  const onRow = (kind) => `GATE kind=${kind} rule=four-fixes row=E-utazzo-dates-conflict\n`;
  for (const kind of ['continue', 'new-fix', 'process']) {
    const r = p.msg(onRow(kind) + wide);
    assert.equal(r.denied, true, kind);
    assert.match(r.why, /except=D170/, kind);
  }
  assert.equal(p.msg(`GATE kind=continue rule=four-fixes row=E-x\n${wide}`).denied, true);
  assert.equal(p.msg(`ANSWER: ${wide}`).denied, true);
  assert.equal(p.msg('ANSWER: the count covers all 56 IPOs.').denied, false);
  assert.equal(p.msg(`${onRow('handover')}Branch claude/x.`).denied, false);
});

test('review SG-2 and SG-6: the home page is a live page, staging is not; curly quotes work', () => {
  const p = project();
  const wrong = (page, proof = '"home shows a wrong count"') =>
    p.start(`GATE kind=wrong-value rule=wrong-value row=E-x page=${page} proof=${proof}`);
  assert.equal(wrong('https://ipodhan.com/').denied, false);
  assert.equal(wrong('https://ipodhan.com').denied, false);
  assert.equal(wrong('https://www.ipodhan.com/ipos/a', '\u201chome shows a wrong count\u201d').denied, false);
  assert.equal(wrong('https://staging.ipodhan.com/ipos/a').denied, true);
  assert.equal(wrong('https://ipodhan.com.evil.example/').denied, true);
});

test('review SG-3: a sentence that merely begins with a prefix word is not a prefix', () => {
  const p = project();
  assert.equal(p.start('Handover page: build a new lot size fix').denied, true);
  assert.equal(p.msg('Status page is broken, build a new lot size fix').denied, true);
  assert.equal(p.msg('Answer this by building the fix.').denied, true);
});

test('review SG-4: a missing or unrunnable script never exits 2, which would block the call', () => {
  const hooks = JSON.parse(readFileSync(join(plugin, 'hooks/hooks.json'), 'utf8')).hooks;
  const broken = mkdtempSync(join(tmpdir(), 'broken-'));
  for (const event of ['PreToolUse', 'PostToolUse']) {
    const command = hooks[event][0].hooks[0].command;
    const r = spawnSync('sh', ['-c', command], { input: '{}', env: { PATH: process.env.PATH, CLAUDE_PLUGIN_ROOT: broken }, encoding: 'utf8' });
    assert.notEqual(r.status, 2, event);
    const real = spawnSync('sh', ['-c', command], { input: '{}', env: { PATH: process.env.PATH, CLAUDE_PLUGIN_ROOT: plugin, START_GATE_ROOT: broken }, encoding: 'utf8' });
    assert.equal(real.status, 0, event);
  }
});

test('review SG-5: facts rows of the wrong type are ignored, not trusted and not a crash', () => {
  for (const rows of [5, 'E-x-and-more']) {
    const p = project({ facts: { ...FRESH(), rows } });
    assert.equal(p.start(fix).denied, true, String(rows));
  }
});

test('an honest answer that mentions all IPOs passes; an order about them does not', () => {
  const p = project();
  for (const ok of ['ANSWER: the fix for all IPOs is live.', 'STATUS: 3 checks run on all IPOs, zero wrong.', 'ANSWER: do not build it for all IPOs.']) {
    assert.equal(p.msg(ok).denied, false, ok);
  }
  for (const bad of ['ANSWER: apply the guard to all postponed IPOs.', 'STATUS: green. Please extend it to all IPOs.', 'INFO: ok, then run it for every listed IPO.']) {
    assert.equal(p.msg(bad).denied, true, bad);
  }
});

const info = (p) => p.msg('ANSWER: noted.');
const handover = (p, text = 'HANDOVER: take over from "Cut token cost of progress checks", branch claude/x. row=E-x') => p.start(text);

test('broken rules are noted on a pass, one line each, and silence means all is well', () => {
  assert.equal(info(project()).note, '');
  const bad = project({ facts: { ...FRESH(), reviewed_waiting: 9, broken: ['2 findings have no owner'] } });
  const r = info(bad);
  assert.equal(r.denied, false);
  assert.match(r.note, /9 reviewed fixes waiting, limit 6/);
  assert.match(r.note, /\n2 findings have no owner/);
  assert.equal(bad.msg('no gate line').note, '', 'a refusal carries its reason only');
});

test('a missing, old or unreadable facts file is said, never silent and never blocking', () => {
  for (const [facts, words] of [[null, /no readable facts file/], [{ ...FRESH(), generated_at: hoursAgo(26) }, /facts are 26 hours old/],
    [{ ...FRESH(), reviewed_waiting: 'many' }, /facts file is incomplete/], [{ ...FRESH(), broken: 5 }, null]]) {
    const r = info(project({ facts }));
    assert.equal(r.denied, false);
    if (words) assert.match(r.note, words); else assert.equal(r.note, '');
  }
});

test('a replacement names the open findings that still show the old owner', () => {
  const open_findings = [
    { finding: 'Token sweep too dear', owner: 'Cut token cost of progress checks' },
    { finding: 'Wrong values on InCred', owner: 'Find C38 lost figures' },
  ];
  const p = project({ facts: { ...FRESH(), open_findings } });
  const r = handover(p);
  assert.equal(r.denied, false);
  assert.match(r.note, /Token sweep too dear/);
  assert.doesNotMatch(r.note, /InCred/);
  assert.match(handover(p, 'HANDOVER: branch claude/y. row=E-x').note, /change the owner of any open finding.*2 open findings/s);
  assert.doesNotMatch(info(p).note, /owner/, 'only a replacement is reminded');
  for (const facts of [FRESH(), null, { ...FRESH(), open_findings: 'x' }]) {
    const plain = handover(project({ facts }));
    assert.equal(plain.denied, false);
    assert.match(plain.note, /change the owner of any open finding/);
  }
});

const finding = (over = {}) => ({ finding: 'Wrong value on Meta Tech', owner: 'Coordinator', row: 'E-late', due: hoursAgo(2), waiting: '', ...over });
const withFindings = (...open_findings) => project({ facts: { ...FRESH(), rows: ['E-x', 'E-late', 'E-other'], open_findings } });
const work = (kind, row = 'E-x', extra = '') => `GATE kind=${kind} rule=delivery row=${row}${extra}`;

test('an overdue finding refuses new work, and lets through wrong-value, release, handover, answers and its own row', () => {
  const p = withFindings(finding());
  for (const kind of ['new-fix', 'process', 'spec', 'measure']) {
    const r = p.start(work(kind));
    assert.equal(r.denied, true, kind);
    assert.match(r.why, /past the deadline.*Meta Tech.*row E-late/, kind);
  }
  assert.equal(p.msg(work('continue')).denied, true);
  assert.equal(p.start(work('release')).denied, false);
  assert.equal(p.start(work('handover')).denied, false);
  assert.equal(p.start(work('wrong-value', 'E-x', ' page=https://ipodhan.com/ipos/a proof="page shows 12.14, advert 12.95"')).denied, false);
  assert.equal(p.msg('ANSWER: go with the first option.').denied, false);
  const own = p.start(work('process', 'E-late'));
  assert.equal(own.denied, false);
  assert.match(own.note, /overdue finding: "Wrong value on Meta Tech"/);
});

test('a waiting finding needs a reason and a look-again time ahead; without one, or once passed, it counts by its due date', () => {
  const later = new Date(Date.now() + 3600_000).toISOString();
  const waiting = 'BSE has not published the final prospectus';
  const ok = withFindings(finding({ waiting, look_again: later })).start(work('process'));
  assert.equal(ok.denied, false);
  assert.match(ok.note, /waiting finding: .*BSE has not published.*look again/);
  for (const over of [{ waiting, look_again: hoursAgo(1) }, { waiting }, { waiting, look_again: '2027-01-01' }, { waiting: '-', look_again: later }]) {
    assert.equal(withFindings(finding(over)).start(work('process')).denied, true, JSON.stringify(over));
    // the same finding with its deadline still ahead holds nothing
    const early = withFindings(finding({ ...over, due: later })).start(work('process'));
    assert.equal(early.denied, false, JSON.stringify(over));
    assert.match(early.note, /marked waiting without a named reason and a look-again time ahead/);
  }
});

test('a deadline not yet reached, missing or unreadable holds nothing, and a missing one is counted', () => {
  const soon = new Date(Date.now() + 3600_000).toISOString();
  for (const due of [soon, undefined, 'tomorrow', '2026-01-01', '2026-01-01T10:00:00', 5]) {
    const r = withFindings(finding({ due })).start(work('process'));
    assert.equal(r.denied, false, String(due));
    if (due !== soon) assert.match(r.note, /1 open finding\(s\) have no readable deadline/, String(due));
  }
});

test('old, broken or missing facts warn and never make a finding overdue', () => {
  for (const facts of [null, '{not json', { ...FRESH(), generated_at: hoursAgo(20), open_findings: [finding()] },
    { open_findings: [finding()] }, { ...FRESH(), open_findings: 'none' }]) {
    const p = project({ facts });
    writeFileSync(join(p.root, 'rows.txt'), 'E-x\n');
    assert.equal(p.start(work('process')).denied, false, JSON.stringify(facts));
  }
});

test('replay lists the logged passes the deadlines would have refused, only after the finding was found', () => {
  const p = withFindings();
  const at = (h) => hoursAgo(h);
  const line = (h, kind, row) => JSON.stringify({ at: at(h), tool: 'start_thread', decision: 'pass', kind, row });
  const log = join(p.root, 'replay.jsonl');
  writeFileSync(log, [line(30, 'process', 'E-x'), line(1, 'process', 'E-x'), line(1, 'release', 'E-x'), line(1, 'process', 'E-late'), 'not json'].join('\n'));
  const facts = join(p.root, 'replay.json');
  writeFileSync(facts, JSON.stringify({ open_findings: [finding({ found: at(10) })] }));
  const r = spawnSync('python3', [join(plugin, 'scripts/replay.py'), log, facts], { encoding: 'utf8' });
  assert.match(r.stdout, /4 logged passes judged, 1 would have been refused/);
});

test('a row past its token limit is held until a cause and a new plan are written', () => {
  const p = project({ settings: { ...ON, task_limit: 100 } });
  const tokens = join(p.root, 'tokens');
  mkdirSync(join(tokens, 'sessions'), { recursive: true });
  writeFileSync(join(tokens, 'sessions', 'a.json'), JSON.stringify({ row: 'E-x', total_tokens: 150 }));
  const run = (mode, event) => spawnSync('python3', [script, mode], {
    input: JSON.stringify(event),
    env: { PATH: process.env.PATH, START_GATE_ROOT: p.root, TOKENS_ROOT: tokens, CLAUDE_CODE_REMOTE_SESSION_ID: `cse_${SID}` },
    encoding: 'utf8',
  }).stdout;
  const start = () => run('pre', { tool_name: START, tool_input: { title: 'T', brief: work('process') } });
  assert.match(start(), /used about .* in 1 threads/);
  run('post', { tool_name: 'mcp__claude-artifacts__db_write', tool_response: {}, tool_input: { slug: 'trk-1',
    ops: [{ op: 'update', path: 'issues/E-x', data: { over_limit_cause: 'long reads', over_limit_plan: 'split it' } }] } });
  assert.doesNotMatch(start(), /"deny"/);
});
