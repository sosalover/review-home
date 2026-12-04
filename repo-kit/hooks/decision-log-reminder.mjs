#!/usr/bin/env node
// Claude Code hook for Bash commands, registered for PreToolUse and PostToolUse.
// Before `gh pr create`: blocks it unless the user has approved the pre-PR review and decision log.
// After a PR is opened or marked ready, or after a push: tells Claude to bring the PR description up to date.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// The skill sits beside this hook in a repository's .claude folder, and one level further up in the review-home checkout.
const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOOL = [['..'], ['..', '..']].map((up) => path.join(HERE, ...up, 'skills', 'update-decision-log', 'decision-log.mjs')).find((f) => fs.existsSync(f));
let input = '';
process.stdin.on('data', (c) => (input += c));
process.stdin.on('end', () => {
  let j;
  try { j = JSON.parse(input); } catch { process.exit(0); }
  const cmd = j.tool_input?.command || '', event = j.hook_event_name;
  const out = (o) => console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: event, ...o } }));
  if (event === 'PreToolUse') {
    if (!TOOL || !/\bgh\s+pr\s+create\b/.test(cmd)) return;
    // Check the repository the command runs in, which is not always the one the session started in:
    // a command that begins with "cd <dir> &&" is checked there.
    let dir = j.cwd || process.cwd();
    const cd = cmd.match(/^\s*cd\s+(?:"([^"]+)"|'([^']+)'|(\S+))\s*(?:&&|;)/);
    if (cd) dir = path.resolve(dir, (cd[1] || cd[2] || cd[3]).replace(/^~(?=\/|$)/, os.homedir()));
    try { execFileSync('node', [TOOL, 'check'], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) {
      const why = (e.stderr?.toString() || e.message).trim().split('\n')[0];
      out({ permissionDecision: 'deny', permissionDecisionReason: `Opening a pull request is blocked: ${why} Run the pre-pr-review skill, show the user the review results and the decision log, and record their approval only after they give it. Do not work around this.` });
    }
    return;
  }
  if (/\bgh\s+pr\s+(create|ready)\b/.test(cmd)) out({ additionalContext: 'A pull request was just opened or marked ready from this session. Run the update-decision-log skill for it now, before reporting back, so its description carries the project context, goals and decision log.' });
  else if (/\bgit\s+push\b/.test(cmd)) out({ additionalContext: 'This session just pushed. If the branch has an open pull request and the pushed work made or changed any decisions, run the update-decision-log skill for that pull request. If nothing about the decisions changed, skip it.' });
});
