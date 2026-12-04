import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, DEFAULTS } from '../src/config.mjs';

test('works with no config.json', () => {
  assert.deepEqual(loadConfig('/nonexistent/config.json'), DEFAULTS);
});

test('config.json overrides the defaults it names', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rh-')), 'config.json');
  fs.writeFileSync(f, JSON.stringify({ org: 'acme' }));
  const c = loadConfig(f);
  assert.equal(c.org, 'acme');
  assert.equal(c.refreshMinutes, DEFAULTS.refreshMinutes);
});

test('a broken config.json is reported, not ignored', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rh-')), 'config.json');
  fs.writeFileSync(f, '{ nope');
  assert.throws(() => loadConfig(f), /not valid JSON/);
});
