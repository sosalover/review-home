import test from 'node:test';
import assert from 'node:assert/strict';
import { extract, compose, clean, START, END } from '../skills/update-decision-log/decision-log.mjs';

test('extract reads the block, or null when there is none', () => {
  assert.equal(extract(`intro\n${START}\n## Decision log\n${END}\nend`), '## Decision log');
  assert.equal(extract('no log here'), null);
  assert.equal(extract(null), null);
});

test('compose makes the three parts the whole description, dropping what was there', () => {
  const first = compose('## What\n\nOld text', 'first');
  assert.equal(first, `${START}\nfirst\n${END}\n`);
  const again = compose(`Intro\n\n${first}Footer`, 'costs $1 and $&');
  assert.equal(again, `${START}\ncosts $1 and $&\n${END}\n`);
});

test('compose keeps hidden markers that other tools left in the description', () => {
  const out = compose('Old text\n<!-- slack-ts: 123.456 -->\nMore old text', 'new');
  assert.equal(out, `${START}\nnew\n${END}\n\n<!-- slack-ts: 123.456 -->\n`);
});

test('compose with keepRest puts the block first and the old text after it', () => {
  const kept = compose(`Intro\n\n${START}\nold\n${END}\nFooter`, 'new', true);
  assert.ok(kept.startsWith(`${START}\nnew\n${END}\n\nIntro`));
  assert.ok(kept.trimEnd().endsWith('Footer'));
  assert.equal(extract(kept), 'new');
});

test('clean drops Considered entries, including wrapped ones, and nothing else', () => {
  const log = ['### 1. Use a queue', '', '- **Why:** load', '- **Considered:** polling, which', '  was simpler but slower', '- **Made by:** Human', '* **Considered**: nothing', '- **Where:** src/q.js', '', 'We considered this carefully.'].join('\n');
  assert.equal(clean(log), ['### 1. Use a queue', '', '- **Why:** load', '- **Made by:** Human', '- **Where:** src/q.js', '', 'We considered this carefully.'].join('\n'));
});

import { fold, trimGoals, plain, countDecisions } from '../skills/update-decision-log/decision-log.mjs';

const LOG = ['## Project context', '', 'Ctx.', '', '## Goals of this PR', '', '- One goal', '  that wraps', '- Two', '', 'Not in this PR: the rest', '', '**Checked:** tests', '', '## Decision log', '', '_Updated today._', '', '### 1. Use `compose` for $1', '', '- **Why:** order', '- **Made by:** Human', '', '### 2. Keep markers', '', '- **Why:** tools', '', '### Not explained', '', '- Nothing.'].join('\n');

test('trimGoals keeps the goal bullets and drops what follows them', () => {
  const out = trimGoals(LOG);
  assert.match(out, /- One goal\n {2}that wraps\n- Two\n\n## Decision log/);
  assert.doesNotMatch(out, /Not in this PR|Checked/);
  assert.equal(trimGoals('## Goals of this PR\n\nJust prose.\n\n## Decision log'), '## Goals of this PR\n\nJust prose.\n\n## Decision log');
});

test('fold turns numbered decisions into disclosures and leaves Not explained open', () => {
  const out = fold(LOG);
  assert.match(out, /<details>\n<summary><b>1\. Use <code>compose<\/code> for \$1<\/b><\/summary>\n\n- \*\*Why:\*\* order\n- \*\*Made by:\*\* Human\n\n<\/details>/);
  assert.match(out, /<\/details>\n\n### Not explained\n\n- Nothing\.$/);
  assert.match(out, /_Updated today\._/);
  assert.equal(fold(out), out, 'folding twice changes nothing');
  assert.equal(countDecisions(out), 2);
  assert.equal(countDecisions(LOG), 2);
});

test('plain gives the folded log back as headings for the terminal', () => {
  const back = plain(fold(LOG));
  assert.match(back, /### 1\. Use `compose` for \$1\n\n- \*\*Why:\*\* order/);
  assert.doesNotMatch(back, /details|summary/);
});
