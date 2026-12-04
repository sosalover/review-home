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

import { parseTickets, mergeTickets, keysIn } from '../src/jira.mjs';

test('reads a ticket list out of a model reply, dropping anything without a real key', () => {
  const reply = 'Here you go:\n```json\n[{"key":"SHOP-7","summary":"Cart","status":"To Do","type":"Task","parentKey":"SHOP-1","parentSummary":"Checkout"},{"key":"nope"}]\n```';
  assert.deepEqual(parseTickets(reply), [{ key: 'SHOP-7', summary: 'Cart', status: 'To Do', type: 'Task', parentKey: 'SHOP-1', parentSummary: 'Checkout' }]);
  assert.throws(() => parseTickets('no list here'));
});

test('merges looked-up tickets without overwriting the cache file', () => {
  const j = mergeTickets({ epics: { 'SHOP-1': { summary: 'Kept', description: 'd' } }, issues: {} }, [
    { key: 'SHOP-7', summary: 'Cart', status: 'To Do', type: 'Task', parentKey: 'SHOP-1', parentSummary: 'Checkout' },
    { key: 'SHOP-9', summary: 'Search', status: 'To Do', type: 'Epic', parentKey: null, parentSummary: null },
  ]);
  assert.equal(j.epics['SHOP-1'].summary, 'Kept');
  assert.equal(j.issues['SHOP-7'].epic, 'SHOP-1');
  assert.equal(j.epics['SHOP-9'].summary, 'Search');
  assert.deepEqual(keysIn('fix/shop-7-cart and SHOP-9'), ['SHOP-7', 'SHOP-9']);
});
