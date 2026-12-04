import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { listProjects, saveProject, removeProject, projectFor } from '../src/project.mjs';

test('saves, lists and removes a project, keeping its folder', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rh-projects-'));
  saveProject({ id: 'SHOP-1', title: 'SHOP-1 Checkout', keys: ['SHOP-1'] }, root);
  assert.deepEqual(listProjects(root), [{ description: '', sessions: [], id: 'SHOP-1', title: 'SHOP-1 Checkout', keys: ['SHOP-1'] }]);
  removeProject('SHOP-1', root);
  assert.deepEqual(listProjects(root), []);
  assert.ok(fs.existsSync(path.join(root, 'SHOP-1')));
});

test('matches work to a project by its key or by a ticket whose parent is the key', () => {
  const projects = [{ id: 'SHOP-1', keys: ['SHOP-1'] }], jira = { issues: { 'SHOP-7': { epic: 'SHOP-1' }, 'OPS-2': { epic: null } } };
  assert.equal(projectFor(['SHOP-1'], projects, jira)?.id, 'SHOP-1');
  assert.equal(projectFor(['SHOP-7'], projects, jira)?.id, 'SHOP-1');
  assert.equal(projectFor(['OPS-2'], projects, jira), null);
  assert.equal(projectFor([], projects, jira), null);
});
