import fs from 'node:fs';

const KEY = /\b[A-Z][A-Z0-9]+-\d+\b/g;

export function loadJira(file) {
  let j = {};
  try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* no cache: Jira is optional */ }
  return { fetchedAt: j.fetchedAt || null, issues: j.issues || {}, epics: j.epics || {} };
}

export function keysOf(pr) {
  return [...new Set(`${pr.title} ${pr.head}`.toUpperCase().match(KEY) || [])];
}

/** Whether a Jira cache was provided (data/jira-cache.json); without one, PRs are grouped by repository. */
export const hasJira = (jira) => Object.keys(jira.epics || {}).length + Object.keys(jira.issues || {}).length > 0;

/** The group a PR belongs to on the home list: its epic when the cache knows it, else its repository. */
export function epicOf(pr, jira) {
  if (!hasJira(jira)) return { id: `repo-${pr.repo}`, title: pr.repo, description: '' };
  const keys = keysOf(pr);
  if (!keys.length) return { id: '~none', title: 'No ticket', description: 'No Jira key in the title or branch name.' };
  for (const k of keys) {
    const epicKey = jira.epics[k] ? k : jira.issues[k]?.epic;
    if (epicKey && jira.epics[epicKey]) return { id: epicKey, title: `${epicKey} ${jira.epics[epicKey].summary}`, description: jira.epics[epicKey].description || '' };
  }
  if (keys.some((k) => jira.issues[k])) return { id: '~noepic', title: 'No epic', description: 'Tickets that have no parent epic in Jira.' };
  const project = keys[0].split('-')[0];
  return { id: `~uncached-${project}`, title: `${project} (not in the Jira cache)`, description: 'Refresh data/jira-cache.json to place these under their epic.' };
}
