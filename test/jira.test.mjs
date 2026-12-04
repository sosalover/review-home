import test from 'node:test';
import assert from 'node:assert/strict';
import { epicOf, keysOf, loadJira } from '../src/jira.mjs';

const pr = (title, head = 'main', repo = 'acme/shop') => ({ title, head, repo });
const jira = {
  epics: { 'SHOP-100': { summary: 'Checkout redesign', description: 'One-page checkout.' } },
  issues: { 'SHOP-101': { summary: 'Autocomplete', status: 'Done', epic: 'SHOP-100' }, 'SHOP-117': { summary: 'Flaky test', status: 'To Do', epic: null } },
};

test('finds Jira keys in the title and branch', () => {
  assert.deepEqual(keysOf(pr('Fix cart', 'shop-117-cart')), ['SHOP-117']);
});

test('groups a PR under its epic, or explains why it cannot', () => {
  assert.equal(epicOf(pr('SHOP-101 autocomplete'), jira).id, 'SHOP-100');
  assert.equal(epicOf(pr('SHOP-117 flaky'), jira).id, '~noepic');
  assert.equal(epicOf(pr('OPS-9 deploy'), jira).id, '~uncached-OPS');
  assert.equal(epicOf(pr('No ticket here'), jira).id, '~none');
});

test('without a Jira cache, groups by repository', () => {
  const none = loadJira('/nonexistent/jira-cache.json');
  assert.deepEqual(epicOf(pr('SHOP-101 autocomplete'), none), { id: 'repo-acme/shop', title: 'acme/shop', description: '' });
});
