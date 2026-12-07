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
