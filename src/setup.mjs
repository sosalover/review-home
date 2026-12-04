#!/usr/bin/env node
// Install the review flow for every Claude Code session on this machine:
//   node src/setup.mjs            link the skills into ~/.claude/skills and register the hook in ~/.claude/settings.json
//   node src/setup.mjs --remove   undo both
//   node src/setup.mjs --status   say what is installed, change nothing
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLAUDE = path.join(os.homedir(), '.claude');
const SETTINGS = path.join(CLAUDE, 'settings.json');
const SKILLS = fs.readdirSync(path.join(ROOT, 'skills')).filter((d) => fs.existsSync(path.join(ROOT, 'skills', d, 'SKILL.md')));
const HOOK = `node "${path.join(ROOT, 'repo-kit', 'hooks', 'decision-log-reminder.mjs')}"`;
const EVENTS = ['PreToolUse', 'PostToolUse'];

const linkOf = (name) => { try { return fs.realpathSync(path.join(CLAUDE, 'skills', name)); } catch { return null; } };
const readSettings = () => { try { return JSON.parse(fs.readFileSync(SETTINGS, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return {}; throw new Error(`${SETTINGS} is not valid JSON. Fix it and run this again.`); } };
const hasHook = (s, event) => (s.hooks?.[event] || []).some((h) => (h.hooks || []).some((x) => x.command === HOOK));

/** What is in place. Used by the home page to say when the flow is not installed. */
export function status() {
  let settings = {};
  try { settings = readSettings(); } catch { /* reported by setup itself */ }
  return {
    skills: SKILLS.map((name) => ({ name, linked: linkOf(name) === fs.realpathSync(path.join(ROOT, 'skills', name)) })),
    hook: EVENTS.every((e) => hasHook(settings, e)),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = process.argv[2];
  const has = (cmd, args) => { try { execFileSync(cmd, args, { stdio: 'ignore' }); return true; } catch { return false; } };
  if (arg === '--status' || !arg) {
    console.log('Needed on this machine:');
    console.log(`  ${has('gh', ['auth', 'status']) ? 'ok     ' : 'MISSING'} GitHub CLI, signed in (gh auth login)`);
    console.log(`  ${has('claude', ['--version']) ? 'ok     ' : 'MISSING'} Claude Code CLI`);
    console.log(`  ${has('tmux', ['-V']) ? 'ok     ' : 'optional'} tmux (keeps the home page beside the sessions)`);
  }
  if (arg === '--status') {
    const st = status();
    for (const s of st.skills) console.log(`  ${s.linked ? 'ok     ' : 'MISSING'} skill /${s.name}`);
    console.log(`  ${st.hook ? 'ok     ' : 'MISSING'} hook in ${SETTINGS}`);
    process.exit(0);
  }
  const remove = arg === '--remove';
  fs.mkdirSync(path.join(CLAUDE, 'skills'), { recursive: true });
  for (const name of SKILLS) {
    const dest = path.join(CLAUDE, 'skills', name), src = path.join(ROOT, 'skills', name);
    const ours = linkOf(name) === fs.realpathSync(src);
    if (remove) { if (ours) { fs.unlinkSync(dest); console.log(`removed skill /${name}`); } continue; }
    if (ours) { console.log(`skill /${name} already linked`); continue; }
    if (fs.existsSync(dest)) { console.log(`SKIPPED skill /${name}: ${dest} already exists and is not ours`); continue; }
    fs.symlinkSync(src, dest);
    console.log(`linked skill /${name}`);
  }
  const settings = readSettings();
  let changed = false;
  for (const event of EVENTS) {
    if (remove) {
      const before = JSON.stringify(settings.hooks?.[event] || []);
      const kept = (settings.hooks?.[event] || []).filter((h) => !(h.hooks || []).some((x) => x.command === HOOK));
      if (JSON.stringify(kept) !== before) { changed = true; if (kept.length) settings.hooks[event] = kept; else delete settings.hooks[event]; }
    } else if (!hasHook(settings, event)) {
      settings.hooks ??= {};
      (settings.hooks[event] ??= []).push({ matcher: 'Bash', hooks: [{ type: 'command', command: HOOK }] });
      changed = true;
    }
  }
  if (remove && settings.hooks && !Object.keys(settings.hooks).length) delete settings.hooks;
  if (changed) {
    if (fs.existsSync(SETTINGS)) fs.copyFileSync(SETTINGS, `${SETTINGS}.before-review-home`);
    fs.writeFileSync(SETTINGS, JSON.stringify(settings, null, 2) + '\n');
    console.log(`${remove ? 'removed the hook from' : 'registered the hook in'} ${SETTINGS} (previous version saved beside it)`);
  } else console.log(remove ? 'no hook to remove' : 'hook already registered');
  if (!remove) console.log('\nFrom now on, a Claude Code session in any repository cannot run "gh pr create" until you approve its /pre-pr-review.\nSessions already running pick this up after a restart. Undo with: npm run setup -- --remove');
}
