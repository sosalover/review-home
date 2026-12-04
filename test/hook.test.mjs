import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HOOK = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'repo-kit', 'hooks', 'decision-log-reminder.mjs');
const CREATE = ['gh', 'pr', 'create'].join(' ');

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rh-hook-'));
  execFileSync('git', ['init', '-q', '-b', 'work', dir]);
  return fs.realpathSync(dir);
}
function run(event, cwd, command) {
  const out = execFileSync('node', [HOOK], { input: JSON.stringify({ hook_event_name: event, cwd, tool_input: { command } }) }).toString();
  return out ? JSON.parse(out).hookSpecificOutput : null;
}

test('blocks opening a pull request without an approved draft, and says which repository it checked', () => {
  const here = repo();
  const r = run('PreToolUse', here, `${CREATE} --fill`);
  assert.equal(r.permissionDecision, 'deny');
  assert.match(r.permissionDecisionReason, new RegExp(here.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('follows a leading cd, so the repository the command runs in is the one checked', () => {
  const here = repo(), there = repo();
  for (const cmd of [`cd ${there} && ${CREATE}`, `cd "${there}" && ${CREATE}`, `cd '${there}'; ${CREATE}`]) {
    assert.match(run('PreToolUse', here, cmd).permissionDecisionReason, new RegExp(`${path.basename(there)}/`), cmd);
  }
});

test('leaves other commands alone, and reminds after a pull request is opened', () => {
  const here = repo();
  assert.equal(run('PreToolUse', here, 'ls -la'), null);
  assert.match(run('PostToolUse', here, CREATE).additionalContext, /update-decision-log/);
});
