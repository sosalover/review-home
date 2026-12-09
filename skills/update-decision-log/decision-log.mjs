#!/usr/bin/env node
// Read or write the standard block (project context, goals, decision log) in a pull request description.
//   decision-log.mjs read  <pr-url-or-number>
//   decision-log.mjs write <pr-url-or-number> <markdown-file> [--keep-rest]
//   decision-log.mjs draft        print where this branch's draft lives before it has a PR
//   decision-log.mjs approve      record that the user approved the draft and the files as they are now
//   decision-log.mjs check        exit 0 if that approval still matches the draft and the files
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const START = '<!-- decision-log:start v1 -->';
export const END = '<!-- decision-log:end -->';
const REQUIRED = ['## Project context', '## Goals of this PR', '## Decision log'];
const BLOCK = /<!-- decision-log:start[^>]*-->([\s\S]*?)<!-- decision-log:end -->/;

/** The log inside a PR description, or null. */
export function extract(body) { const m = (body || '').match(BLOCK); return m ? m[1].trim() : null; }
/** The log without "Considered" entries: the format dropped them, but older logs and older sessions still carry them. */
export function clean(log) {
  const out = [];
  let skipping = false;
  for (const line of log.replace(/\r\n/g, '\n').split('\n')) {
    if (/^\s*[-*]\s*\*\*Considered:?\*\*/.test(line)) { skipping = true; continue; }
    // A dropped entry may wrap onto indented lines; it ends at the next bullet, heading or blank line.
    if (skipping && /^\s+\S/.test(line) && !/^\s*[-*]\s/.test(line)) continue;
    skipping = false;
    out.push(line);
  }
  return out.join('\n').trim();
}
const section = (lines, heading) => { const a = lines.findIndex((l) => l.trim() === heading); if (a === -1) return null; let b = lines.findIndex((l, i) => i > a && /^## /.test(l)); if (b === -1) b = lines.length; return [a, b]; };

/** The goals are a list and nothing more: anything between the last bullet and the next part is dropped. */
export function trimGoals(log) {
  const lines = log.split('\n'), at = section(lines, '## Goals of this PR');
  if (!at) return log;
  const kept = [];
  let inBullet = false;
  for (const line of lines.slice(at[0] + 1, at[1])) {
    if (/^\s*[-*]\s/.test(line)) { kept.push(line); inBullet = true; }
    else if (inBullet && /^\s+\S/.test(line)) kept.push(line); // a bullet that wraps
    else inBullet = false;
  }
  if (!kept.length) return log; // nothing recognisable as a list: leave it for a person to sort out
  return [...lines.slice(0, at[0] + 1), '', ...kept, '', ...lines.slice(at[1])].join('\n');
}

/**
 * Each numbered decision becomes a disclosure: only its title shows until it is opened.
 * "Not explained" stays open, since it is the part a reviewer must not miss.
 */
export function fold(log) {
  const lines = log.split('\n'), at = section(lines, '## Decision log');
  if (!at) return log;
  const out = lines.slice(0, at[0] + 1);
  let i = at[0] + 1;
  while (i < at[1]) {
    const m = lines[i].match(/^### (\d+\..*)$/);
    if (!m) { out.push(lines[i++]); continue; }
    let j = i + 1;
    while (j < at[1] && !/^#{2,3} /.test(lines[j]) && !/^<details>/.test(lines[j])) j++;
    const title = m[1].trim().replace(/`([^`]+)`/g, '<code>$1</code>');
    out.push('<details>', `<summary><b>${title}</b></summary>`, '', lines.slice(i + 1, j).join('\n').trim(), '', '</details>', '');
    i = j;
  }
  return [...out, ...lines.slice(at[1])].join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** The log as plain markdown again, for reading in a terminal. */
export function plain(log) {
  return log.replace(/<details>\s*\n?<summary>(?:<b>)?(.*?)(?:<\/b>)?<\/summary>/g, (_, t) => `### ${t.replace(/<\/?code>/g, '`')}`).replace(/^<\/details>\s*$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
}

/** How many decisions a log holds, in either the folded or the older heading form. */
export const countDecisions = (log) => (log.match(/^### \d+\.|^<summary>(?:<b>)?\s*\d+\./gm) || []).length;

/**
 * The new description: the three parts, first and by default alone. Whatever else the old description
 * held is dropped, unless keepRest is set, in which case it follows the block. Hidden HTML comments are
 * always kept, after the block: other tools leave markers in them (a Slack thread id, for one).
 */
export function compose(body, log, keepRest = false) {
  const block = `${START}\n${fold(trimGoals(clean(log)))}\n${END}`;
  // A function replacement, so "$" in the text is not read as a replacement pattern.
  const rest = (body || '').replace(/\r\n/g, '\n').replace(BLOCK, () => '').trim();
  const tail = keepRest ? rest : (rest.match(/<!--[\s\S]*?-->/g) || []).join('\n');
  return tail ? `${block}\n\n${tail}\n` : `${block}\n`;
}

// Real paths on both sides: the skill folder is usually reached through a symlink (~/.claude/skills),
// and Node resolves the link for import.meta.url but not for process.argv[1].
const runDirectly =
  Boolean(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));

if (runDirectly) {
  const [cmd, pr, file] = process.argv.slice(2);
  if (['draft', 'approve', 'check'].includes(cmd)) {
    // Inside .git, so the draft is never committed; one file per branch.
    const git = (args, env) => execFileSync('git', args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
    const branch = (git(['branch', '--show-current']) || 'detached').replace(/[^A-Za-z0-9_.-]/g, '-');
    const draft = path.resolve(git(['rev-parse', '--git-path', `decision-log-${branch}.md`]));
    if (cmd === 'draft') { console.log(draft); process.exit(0); }
    // What was approved: the draft's text, and the tracked and untracked files as they stand. Hashing
    // the working tree (through a throwaway index) gives the same answer before and after committing it.
    const state = () => {
      const index = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'decision-log-')), 'index');
      git(['add', '-A'], { GIT_INDEX_FILE: index });
      return `${git(['write-tree'], { GIT_INDEX_FILE: index })} ${createHash('sha256').update(fs.readFileSync(draft)).digest('hex')}`;
    };
    const mark = `${draft}.approved`;
    if (!fs.existsSync(draft)) { console.error(`No draft for this branch at ${draft}. Run the pre-pr-review skill first.`); process.exit(1); }
    const missing = REQUIRED.filter((h) => !new RegExp(`^${h}`, 'm').test(fs.readFileSync(draft, 'utf8')));
    if (missing.length) { console.error(`The draft is missing: ${missing.join(', ')}`); process.exit(1); }
    if (cmd === 'approve') { fs.writeFileSync(mark, state() + '\n'); console.log('Approval recorded for this branch.'); process.exit(0); }
    if (!fs.existsSync(mark)) { console.error('The user has not approved the review results and decision log for this branch.'); process.exit(1); }
    if (fs.readFileSync(mark, 'utf8').trim() !== state()) { console.error('The files or the draft changed after the user approved them, so the approval no longer applies.'); process.exit(1); }
    console.log('Approved, and nothing has changed since.');
    process.exit(0);
  }
  if (!['read', 'write'].includes(cmd) || !pr || (cmd === 'write' && !file)) { console.error('usage: decision-log.mjs read <pr> | write <pr> <file> | draft | approve | check'); process.exit(2); }
  const body = execFileSync('gh', ['pr', 'view', pr, '--json', 'body', '-q', '.body']).toString();
  if (cmd === 'read') { console.log(extract(body) ?? 'No decision log in this pull request yet.'); process.exit(0); }
  const log = fs.readFileSync(file, 'utf8');
  const missing = REQUIRED.filter((h) => !new RegExp(`^${h}`, 'm').test(log));
  if (missing.length) { console.error(`The file is missing: ${missing.join(', ')}`); process.exit(1); }
  if (/^### Pre-PR review/m.test(log)) { console.error('The pre-PR review results do not go in the pull request. Remove that section.'); process.exit(1); }
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'decision-log-')), 'body.md');
  const keepRest = process.argv.includes('--keep-rest');
  fs.writeFileSync(tmp, compose(body, log, keepRest));
  execFileSync('gh', ['pr', 'edit', pr, '--body-file', tmp], { stdio: 'inherit' });
  console.log(`Description of ${pr} is now the project context, goals and decision log${keepRest ? ', followed by what was there before' : ''}.`);
}
