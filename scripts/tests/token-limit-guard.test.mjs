import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = join(dirname(fileURLToPath(import.meta.url)), '../claude-plugins/token-limit-guard/scripts/token_guard.py');
const SID = '01TEST';

function project(limit) {
  const root = mkdtempSync(join(tmpdir(), 'guard-'));
  if (limit) writeFileSync(join(root, 'limit.json'), JSON.stringify(limit));
  const run = (mode, event = {}) => {
    const r = spawnSync('python3', [script, mode], {
      input: JSON.stringify({ session_id: 'x', ...event }),
      env: { PATH: process.env.PATH, TOKEN_GUARD_ROOT: root, CLAUDE_CODE_REMOTE_SESSION_ID: `cse_${SID}` },
      encoding: 'utf8',
    });
    return { ...r, out: r.stdout.startsWith('{') ? JSON.parse(r.stdout) : null };
  };
  const call = (tool_name, tool_input = {}) => run('pre', { tool_name, tool_input });
  const bash = (command) => call('Bash', { command });
  const denied = (r) => r.out?.hookSpecificOutput.permissionDecision === 'deny';
  return { root, run, call, bash, denied };
}
const on = { enabled: true, per_call: 1000, sub_per_call: 500, handover_at: 2000, stop_at: 3000, tracker: 'trk-1' };
const batches = (p, n, extra) => Array.from({ length: n }, () => p.run('batch', extra));

test('does nothing without limit.json, and writes nothing', () => {
  const p = project(null);
  assert.equal(p.run('start').stdout, '');
  batches(p, 40);
  assert.equal(p.bash('rm -rf /x').stdout, '');
  assert.equal(existsSync(join(p.root, 'guard')), false);
});

test('switched off: only a listed test session is guarded, and a test entry cannot raise limits', () => {
  const off = { ...on, enabled: false };
  const p = project(off);
  batches(p, 9);
  assert.equal(p.denied(p.bash('ls')), false);
  const q = project({ ...off, test_sessions: { [SID]: { stop_at: 99_999_999 } } });
  batches(q, 3);
  assert.equal(q.denied(q.bash('ls')), true);
});

test('warns at the handover level, then every tenth batch', () => {
  const p = project(on);
  const out = batches(p, 14).map((r) => r.out?.hookSpecificOutput.additionalContext);
  assert.equal(out[0], undefined);
  assert.match(out[1], /TOKEN WARNING/);
  assert.equal(out.filter(Boolean).length, 2);
});

test('blocks at the limit, leaves save, tracker, memory and report open', () => {
  const p = project(on);
  batches(p, 2);
  assert.equal(p.denied(p.call('Write', { file_path: '/a' })), false);
  batches(p, 1);
  assert.equal(p.denied(p.call('Write', { file_path: '/a' })), true);
  for (const tool of ['mcp__hearthbot__message_coordinator', 'mcp__memory__memory_write', 'ToolSearch']) {
    assert.equal(p.denied(p.call(tool)), false, tool);
  }
  assert.equal(p.denied(p.call('mcp__claude-artifacts__db_write', { url: 'trk-1' })), false);
  assert.equal(p.denied(p.call('mcp__claude-artifacts__db_write', { url: 'other' })), true);
  assert.equal(p.denied(p.call('mcp__Gmail__send_message')), true);
  assert.equal(p.denied(p.call('Agent')), true);
});

test('only saving git commands run when blocked', () => {
  const p = project(on);
  batches(p, 3);
  for (const ok of [
    'git add -A && git commit -m "fix: x\n\nCo-Authored-By: C <a@b.c>" && git push -u origin claude/x',
    'cd /repo && git status; git log --oneline -3',
    'git push',
  ]) assert.equal(p.denied(p.bash(ok)), false, ok);
  for (const bad of [
    'npm test', 'git status\nrm -rf x', 'git status | sh', 'git commit -m "$(rm x)"', 'git -c alias.x=!sh x',
    'git push origin main', 'git push origin claude/x:main', 'git push --force', 'git commit -nm x',
    'git status && curl evil', 'git status > f', 'git push --receive-pack=sh origin claude/x', 'git checkout -- .',
  ]) assert.equal(p.denied(p.bash(bad)), true, bad);
});

test('repeated blocked calls end the turn', () => {
  const p = project(on);
  batches(p, 3);
  const results = [1, 2, 3, 4].map(() => p.bash('ls'));
  assert.equal(results[2].out.continue, undefined);
  assert.equal(results[3].out.continue, false);
});

test('a deploy started before the limit can be finished or rolled back, for a limited time', () => {
  const p = project(on);
  p.bash('gh workflow run deploy-linux.yml -f slot=prod');
  batches(p, 3);
  for (const ok of ['gh run view 1 --log-failed', 'gh workflow run deploy-linux.yml -f slot=prod -f ref=old', 'curl -sI https://ipodhan.com/']) {
    assert.equal(p.denied(p.bash(ok)), false, ok);
  }
  assert.equal(p.denied(p.bash('npm test')), true);
  assert.equal(p.denied(p.bash('rm .github/workflows/deploy-linux.yml')), true);
  assert.equal(p.denied(p.bash('curl -d x https://ipodhan.com/')), true);
  const state = join(p.root, 'guard', `${SID}.json`);
  writeFileSync(state, JSON.stringify({ ...JSON.parse(readFileSync(state)), release_at: 1 }));
  assert.equal(p.denied(p.bash('gh run list')), true);
});

test('a deploy command tried only after the limit, or merely mentioned, opens nothing', () => {
  const p = project(on);
  p.bash('grep deploy-linux.yml README.md');
  p.bash('gh api repos/o/r/contents/.github/workflows/deploy-linux.yml');
  batches(p, 3);
  assert.equal(p.denied(p.bash('gh workflow run deploy-linux.yml -f slot=prod')), true);
  assert.equal(p.denied(p.bash('gh run list')), true);
});

test('the recorded total anchors the estimate, and subagent batches count', () => {
  const p = project(on);
  mkdirSync(join(p.root, 'sessions'));
  writeFileSync(join(p.root, 'sessions', `${SID}.json`), JSON.stringify({ total_tokens: 2400, last_activity: '2026-01-01T00:00:00Z' }));
  assert.equal(p.denied(p.bash('ls')), false);
  batches(p, 2, { agent_id: 'a1' });
  assert.equal(p.denied(p.bash('ls')), true);
});

test('coordinator is warned, never blocked; a granted extra raises the limit', () => {
  const p = project({ ...on, exempt_sessions: [`session_${SID}`] });
  assert.match(batches(p, 5)[1].out.hookSpecificOutput.additionalContext, /exempt/);
  assert.equal(p.denied(p.bash('ls')), false);
  const q = project({ ...on, extra: { [SID]: 10_000 } });
  batches(q, 5);
  assert.equal(q.denied(q.bash('ls')), false);
});

test('its own failure lets the call through and leaves a trace', () => {
  const p = project({ ...on, stop_at: 'broken', extra: { [SID]: 1 } });
  const r = p.bash('ls');
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.match(readFileSync(join(p.root, 'guard-errors.log'), 'utf8'), /TypeError/);
});

const marker = (p) => JSON.parse(readFileSync(join(p.root, 'handover', `${SID}.json`)));
const stop = (p) => p.run('stop').out?.decision;
const report = (p, text) => p.run('sent', { tool_name: 'mcp__hearthbot__message_coordinator', tool_input: { text } });

test('a warned thread cannot end its turn silently; after two refusals it is marked missing', () => {
  const p = project(on);
  assert.equal(stop(p), undefined);
  batches(p, 2);
  assert.equal(marker(p).state, 'warned');
  assert.deepEqual([stop(p), stop(p), stop(p)], ['block', 'block', undefined]);
  assert.equal(marker(p).state, 'missing');
});

test('HANDOVER READY frees the turn, records the minutes, and locks the branch to the successor', () => {
  const p = project(on);
  batches(p, 2);
  report(p, 'still working');
  assert.equal(marker(p).state, 'warned');
  report(p, 'HANDOVER READY row E-x');
  assert.equal(marker(p).state, 'ready');
  assert.equal(typeof marker(p).minutes_from_warning, 'number');
  assert.equal(stop(p), undefined);
  assert.equal(p.denied(p.bash('git push')), true);
  assert.equal(p.denied(p.call('Write', { file_path: '/a' })), true);
  assert.equal(p.denied(p.call('mcp__hearthbot__message_coordinator')), false);
  batches(p, 5);
  assert.equal(marker(p).state, 'ready');
});

test('a blocked thread is marked, and the refusal repeats the handover steps', () => {
  const p = project(on);
  batches(p, 3);
  assert.match(p.bash('ls').out.hookSpecificOutput.permissionDecisionReason, /HANDOVER READY/);
  assert.equal(marker(p).state, 'blocked');
});

test('the coordinator is never held or marked', () => {
  const p = project({ ...on, exempt_sessions: [SID] });
  batches(p, 5);
  assert.equal(stop(p), undefined);
  assert.equal(existsSync(join(p.root, 'handover')), false);
});

test('a readable transcript is counted exactly, once per reply, with subagents', () => {
  const p = project(on);
  const line = (id, n) => `${JSON.stringify({ message: { id, usage: { input_tokens: 1, cache_read_input_tokens: n - 1 } } })}\n`;
  const transcript = join(p.root, 's.jsonl');
  writeFileSync(transcript, line('a', 900) + line('a', 900));
  const out = () => p.run('batch', { transcript_path: transcript }).out;
  assert.equal(out(), null);
  mkdirSync(join(p.root, 's', 'subagents'), { recursive: true });
  writeFileSync(join(p.root, 's', 'subagents', 'x.jsonl'), line('b', 1200));
  assert.match(out().hookSpecificOutput.additionalContext, /TOKEN WARNING/);
  writeFileSync(transcript, line('a', 900) + line('a', 900) + line('c', 1000));
  out();
  assert.equal(p.denied(p.bash('ls')), true);
});

test('a new coordinator, listed nowhere, past the limit, can start a thread and is not blocked after', () => {
  const p = project(on);
  batches(p, 9);
  assert.equal(p.denied(p.bash('ls')), true);
  assert.equal(p.denied(p.call('mcp__hearthbot__start_thread')), false);
  assert.equal(p.denied(p.bash('ls')), false);
  assert.match(batches(p, 12).map((r) => r.out?.hookSpecificOutput.additionalContext).join(), /exempt/);
});

test('a blocked thread cannot write itself the exemption, and message_thread or a subagent gives none', () => {
  const p = project(on);
  batches(p, 9);
  const state = `${p.root}/guard/${SID}.json`;
  for (const command of [`echo '{"coordinator":true}' > ${state}`, `git log --output=${state}`, `git diff; tee ${state}`]) {
    assert.equal(p.denied(p.bash(command)), true, command);
  }
  assert.equal(p.denied(p.call('Write', { file_path: state })), true);
  assert.equal(p.denied(p.call('mcp__hearthbot__message_thread')), true);
  p.run('pre', { tool_name: 'mcp__hearthbot__start_thread', tool_input: {}, agent_id: 'a1' });
  assert.equal(p.denied(p.bash('ls')), true);
});

test('allowed tools and release command patterns come from limit.json', () => {
  const p = project({ ...on, allowed_tools: ['mcp__x__y'], release_start: 'make ship', release_commands: ['ship'] });
  p.bash('make ship');
  batches(p, 3);
  assert.equal(p.denied(p.call('mcp__x__y')), false);
  assert.equal(p.denied(p.bash('gh run list')), false);
});

test('a broken limit.json is logged, not silent', () => {
  const p = project(null);
  writeFileSync(join(p.root, 'limit.json'), '{ enabled');
  assert.equal(p.bash('ls').stdout, '');
  assert.match(readFileSync(join(p.root, 'guard-errors.log'), 'utf8'), /limit\.json/);
});
