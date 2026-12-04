#!/usr/bin/env node
// Add the decision log workflow to a repository:  node repo-kit/install.mjs <path-to-repo>
// Copies the update-decision-log and pre-pr-review skills and the reminder hook into the repo's .claude folder and
// registers the hook in .claude/settings.json. Nothing is committed; review the changes and commit them yourself.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KIT = path.dirname(fileURLToPath(import.meta.url));
const repo = process.argv[2] && path.resolve(process.argv[2]);
if (!repo || !fs.existsSync(path.join(repo, '.git'))) { console.error('usage: node repo-kit/install.mjs <path-to-a-git-repository>'); process.exit(2); }

const dot = path.join(repo, '.claude');
const copy = (from, to) => { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to); console.log('wrote', path.relative(repo, to)); };
for (const [skill, f] of [['update-decision-log', 'SKILL.md'], ['update-decision-log', 'decision-log.mjs'], ['pre-pr-review', 'SKILL.md']]) copy(path.join(KIT, '..', 'skills', skill, f), path.join(dot, 'skills', skill, f));
copy(path.join(KIT, 'hooks', 'decision-log-reminder.mjs'), path.join(dot, 'hooks', 'decision-log-reminder.mjs'));

const file = path.join(dot, 'settings.json');
let settings = {};
if (fs.existsSync(file)) { try { settings = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { console.error(`${file} is not valid JSON; fix it and run this again. The files above were still copied.`); process.exit(1); } }
const command = 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/decision-log-reminder.mjs"';
settings.hooks ??= {};
let added = 0;
for (const event of ['PreToolUse', 'PostToolUse']) {
  settings.hooks[event] ??= [];
  if (settings.hooks[event].some((h) => (h.hooks || []).some((x) => x.command === command))) continue;
  settings.hooks[event].push({ matcher: 'Bash', hooks: [{ type: 'command', command }] });
  added++;
}
if (added) { fs.writeFileSync(file, JSON.stringify(settings, null, 2) + '\n'); console.log('registered the hook in .claude/settings.json'); } else console.log('hook already registered in .claude/settings.json');
console.log('\nDone. Nothing was committed. Review with: git -C', repo, 'status');
