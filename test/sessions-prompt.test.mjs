import test from 'node:test';
import assert from 'node:assert/strict';
import { prPrompt } from '../src/sessions.mjs';

const pr = { url: 'https://github.com/acme/shop/pull/7', title: 'Cart fix', head: 'fix/cart', base: 'main', author: 'sam' };

test('a session started from a PR row is told which PR, and what not to do yet', () => {
  for (const kind of ['mine', 'toReview', 'reviewed']) {
    const text = prPrompt(pr, kind);
    assert.match(text, /https:\/\/github\.com\/acme\/shop\/pull\/7/);
    assert.match(text, /fix\/cart into main/);
  }
  assert.match(prPrompt(pr, 'mine'), /Do not switch branches/);
  assert.match(prPrompt(pr, 'reviewed'), /I am reviewing/);
  assert.match(prPrompt(pr, 'toReview'), /Do not post comments/);
});
