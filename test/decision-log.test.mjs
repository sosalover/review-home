import test from 'node:test';
import assert from 'node:assert/strict';
import { extract, splice, START, END } from '../skills/update-decision-log/decision-log.mjs';

test('extract reads the block, or null when there is none', () => {
  assert.equal(extract(`intro\n${START}\n## Decision log\n${END}\nend`), '## Decision log');
  assert.equal(extract('no log here'), null);
  assert.equal(extract(null), null);
});

test('splice appends a block, then replaces only that block', () => {
  const once = splice('Intro text', 'first');
  assert.equal(once, `Intro text\n\n${START}\nfirst\n${END}\n`);
  const twice = splice(`${once}Footer`, 'costs $1 and $&');
  assert.equal(extract(twice), 'costs $1 and $&');
  assert.ok(twice.startsWith('Intro text') && twice.endsWith('Footer'));
});
