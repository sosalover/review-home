#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { whoami, orgMembers, fetchPerson, stageOf, suggestReviewers, markReady, countDecisions, plainLog } from './github.mjs';
import { findClones, scanSessions, sessionsFor, liveSessions, artifactsFor, prPrompt } from './sessions.mjs';
import os from 'node:os';
import { writeProject, projectDir, projectLogPath, projectLogUrl, listProjects, saveProject, removeProject, projectFor } from './project.mjs';
import { loadJira, epicOf, keysOf, keysIn, cachedTickets, fetchMyTickets, mergeTickets } from './jira.mjs';
import { status as flowStatus } from './setup.mjs';
import { ROOT, loadConfig, openUrl } from './config.mjs';

let config;
try { config = loadConfig(); } catch (e) { console.error(e.message); process.exit(1); }
const jira = mergeTickets(loadJira(path.join(ROOT, 'data', 'jira-cache.json')), cachedTickets());
const argv = process.argv.slice(2);
const flag = (name) => { const i = argv.indexOf(name); return i === -1 ? null : argv[i + 1] ?? ''; };
const DUMP = argv.includes('--dump');

// ---------- styling ----------
const S = { bold: '1', dim: '2', act: '33', wait: '34', good: '32', bad: '31', idle: '2', accent: '36', head: '1;36' };
const STAGES = {
  comments: ['comments', 'act'], changes: ['changes', 'act'], noreviewer: ['no reviewer', 'act'],
  approved: ['approved', 'good'], requested: ['in review', 'wait'], draft: ['draft', 'idle'],
};
const seg = (text, style) => [String(text), style || null];
function fit(line, width, selected) {
  let used = 0, out = '';
  for (const [text, style] of line) {
    if (used >= width) break;
    let t = text;
    if (used + t.length > width) t = t.slice(0, Math.max(0, width - used - 1)) + '…';
    used += t.length;
    out += style && !selected ? `\x1b[${S[style] || style}m${t}\x1b[0m` : t;
  }
  out += ' '.repeat(Math.max(0, width - used));
  return selected ? `\x1b[7m${out}\x1b[0m` : out;
}
const pad = (s, n) => (n <= 0 ? '' : s.length > n ? s.slice(0, n - 1) + '…' : s.padEnd(n));
function wrap(text, width, maxLines) {
  const lines = []; let cur = '';
  for (const w of text.split(/\s+/)) {
    if ((cur + ' ' + w).trim().length > width) { lines.push(cur); cur = w; } else cur = (cur + ' ' + w).trim();
  }
  if (cur) lines.push(cur);
  return lines.slice(0, maxLines);
}
function ago(ms) {
  const m = Math.floor((Date.now() - ms) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  if (m < 1440) return `${Math.floor(m / 60)}h ago`;
  const d = Math.floor(m / 1440);
  return d === 1 ? '1 day ago' : `${d} days ago`;
}
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const why = (s) => (s.onBranch ? 'on this branch' : `mentions this PR ${s.mentions}x`);

// ---------- state ----------
const state = {
  me: null, tabs: [], active: 0, mode: 'list', msg: '',
  people: { all: null, filter: '', idx: 0, error: null },
  repos: { filter: '', idx: 0, project: null },
  tickets: { all: cachedTickets(), filter: '', idx: 0, loading: false, error: null },
  showHidden: false, confirm: null,
  pick: { list: [], idx: 0, pr: null },
  arts: { list: [], idx: 0, title: '' },
  ready: { pr: null, list: null, idx: 0, error: null, confirm: false, busy: false },
  clones: new Map(), sessions: [],
};
const tab = () => state.tabs[state.active];

function nextStep(p) {
  const s = stageOf(p), who = p.reviewers.join(', ');
  if (s === 'comments') return `Reply to ${plural(p.unresolved, 'open comment', 'open comments')}${who ? ` from ${who}` : ''}`;
  if (s === 'changes') return `Changes requested${who ? ` by ${who}` : ''}`;
  if (s === 'noreviewer') return 'Request a reviewer';
  if (s === 'approved') return 'Approved, ready to merge';
  if (s === 'requested') return `Waiting on ${p.requested.join(', ')}`;
  return 'Still a draft';
}

/** Flat list for the active tab: headings, epic blocks and selectable PR rows. */
function buildItems(t, width) {
  const items = [];
  if (t.status === 'loading' && !t.data) return [{ line: [seg('  Loading from GitHub…', 'dim')] }];
  if (t.status === 'error' && !t.data) return [{ line: [seg(`  Could not load: ${t.error}`, 'bad')] }, { line: [seg('  Press r to retry.', 'dim')] }];
  const d = t.data, own = t.login === state.me;
  const row = (p, kind) => {
    const n = sessionsFor(p, state.clones, state.sessions).length;
    const [label, tone] = kind === 'mine' ? STAGES[stageOf(p)] : kind === 'toReview' ? ['to review', 'act'] : ['reviewed', 'idle'];
    const right = [];
    if (width < NARROW) {
      // Sidebar width: number and title; the repo is in the detail pane.
      if (p.ci === 'FAILURE' || p.ci === 'ERROR') right.push(seg(' CI', 'bad'));
      if (p.log) right.push(seg(' log', 'accent'));
      if (n) right.push(seg(` ${n}s`, 'good'));
      const used = right.reduce((a, s) => a + s[0].length, 0);
      return { line: [seg(' '), seg(pad(label, 12), tone), seg(pad(`#${p.number}`, 6), 'accent'), seg(pad(p.title, Math.max(8, width - 19 - used))), ...right], pr: p, kind };
    }
    const line = [seg('  '), seg(pad(label, 12), tone), seg(pad(`#${p.number}`, 6), 'accent'), seg(' ')];
    if (kind !== 'mine') right.push(seg(` @${p.author}`, 'dim'));
    if (p.ci === 'FAILURE' || p.ci === 'ERROR') right.push(seg(' CI fail', 'bad'));
    if (p.log) right.push(seg(' log', 'accent'));
    if (n) right.push(seg(` ${plural(n, 'session', 'sessions')}`, 'good'));
    const rightLen = right.reduce((a, s) => a + s[0].length, 0);
    line.push(seg(pad(p.title, Math.max(10, width - 21 - rightLen))), ...right);
    return { line, pr: p, kind };
  };
  items.push({ line: [seg(` ${own ? 'MY' : `${t.login.toUpperCase()}'S`} PULL REQUESTS `, 'head'), seg(`${d.mine.length}`, 'dim')] });
  if (!d.mine.length) items.push({ line: [seg('  None open.', 'dim')] });
  const ordered = groupsFor(d, own);
  for (const g of ordered) {
    items.push({ line: [] });
    items.push({ line: [seg(` ▸ ${g.e.title}`, 'bold'), seg(`  ${plural(g.prs.length, 'PR', 'PRs')}${g.sessions.length ? `, ${plural(g.sessions.length, 'session', 'sessions')} with no PR` : ''}${g.created ? '  · your project' : ''}`, 'dim')], project: own ? g : null });
    for (const l of wrap(g.e.description, width - 4, 2)) items.push({ line: [seg(`   ${l}`, 'dim')] });
    for (const p of g.prs) items.push(row(p, 'mine'));
    for (const s of g.sessions) items.push(sessionRow(s, width));
  }
  if (own) {
    const fl = floating(d, ordered);
    items.push({ line: [] });
    items.push({ line: [seg(' IN PROGRESS, NO PR YET ', 'head'), seg(`${fl.length}`, 'dim'), seg(`   sessions from the last ${FLOAT_DAYS} days not tied to an open PR${state.showHidden ? ', including hidden ones' : ''}`, 'dim')] });
    if (!fl.length) items.push({ line: [seg('  None. n starts a session in any repo.', 'dim')] });
    for (const s of fl) items.push(sessionRow(s, width));
  }
  items.push({ line: [] });
  items.push({ line: [seg(` REVIEWS ${own ? 'I OWE' : 'THEY OWE'} `, 'head'), seg(`${d.toReview.length}`, 'dim')] });
  if (!d.toReview.length) items.push({ line: [seg('  Nothing waiting.', 'dim')] });
  for (const p of d.toReview) items.push(row(p, 'toReview'));
  if (d.reviewed.length) {
    items.push({ line: [] });
    items.push({ line: [seg(' REVIEWED BEFORE, STILL OPEN ', 'head'), seg(`${d.reviewed.length}`, 'dim')] });
    for (const p of d.reviewed) items.push(row(p, 'reviewed'));
  }
  return items;
}

const NARROW = 96;
const FLOAT_DAYS = config.floatingDays;
const PRE = { working: ['working', 'idle'], drafted: ['log drafted', 'act'], approved: ['approved', 'good'] };
const lastBranch = (s) => [...s.branches].pop() || '';
/** Where a session without a PR stands: has /pre-pr-review drafted the description, and did the user approve it? */
function preStage(s) {
  const draft = path.join(s.cwd, '.git', `decision-log-${(lastBranch(s) || 'detached').replace(/[^A-Za-z0-9_.-]/g, '-')}.md`);
  return fs.existsSync(`${draft}.approved`) ? 'approved' : fs.existsSync(draft) ? 'drafted' : 'working';
}
const HIDDEN_FILE = path.join(os.homedir(), '.review-home', 'hidden-sessions.json');
let hidden = new Set(); try { hidden = new Set(JSON.parse(fs.readFileSync(HIDDEN_FILE, 'utf8'))); } catch { /* nothing hidden yet */ }
function setHidden(id, on) { on ? hidden.add(id) : hidden.delete(id); fs.mkdirSync(path.dirname(HIDDEN_FILE), { recursive: true }); fs.writeFileSync(HIDDEN_FILE, JSON.stringify([...hidden])); }
/** Recent sessions that are not linked to any open pull request on this page. */
// The live-session registry is read at most once a second, not once per row.
let liveAt = 0, liveMap = new Map();
function liveNow() { if (Date.now() - liveAt > 1000) { liveMap = liveSessions(); liveAt = Date.now(); } return liveMap; }
function sessionRow(s, width) {
  const [label, tone] = hidden.has(s.id) ? ['hidden', 'idle'] : liveNow().has(s.id) ? [`● ${PRE[preStage(s)][0]}`, 'good'] : PRE[preStage(s)], where = `${path.basename(s.cwd)}${lastBranch(s) ? ` @${lastBranch(s)}` : ''}`, when = ` ${ago(s.lastActive)}`;
  if (width < NARROW) return { line: [seg(' '), seg(pad(label, 12), tone), seg(pad(s.title, Math.max(8, width - 13 - when.length))), seg(when, 'dim')], session: s };
  return { line: [seg('  '), seg(pad(label, 12), tone), seg(pad(where, 36), 'accent'), seg(' '), seg(pad(s.title, Math.max(10, width - 51 - when.length))), seg(when, 'dim')], session: s };
}
/** Sessions with no open PR that could be listed: recent, still on disk, not closed (unless those are shown). */
function looseSessions(d) {
  const linked = new Set();
  for (const p of [...d.mine, ...d.toReview, ...d.reviewed]) for (const s of sessionsFor(p, state.clones, state.sessions)) linked.add(s.id);
  const home = path.join(os.homedir(), '.review-home');
  return state.sessions.filter((s) => !linked.has(s.id) && (state.showHidden || !hidden.has(s.id)) && !s.cwd.startsWith(home) && fs.existsSync(s.cwd));
}
/**
 * The page's project groups, in display order. A project you created (P) comes first and collects
 * PRs and PR-less sessions by Jira key, or sessions started from its heading. Other PRs fall under
 * their epic as before.
 */
function groupsFor(d, own) {
  const projects = own ? listProjects() : [], groups = new Map();
  for (const pj of projects) groups.set(pj.id, { e: { id: pj.id, title: pj.title, description: pj.description }, prs: [], sessions: [], created: pj });
  for (const p of d.mine) {
    // By Jira key first. Failing that, a PR follows the session that produced it: if the PR's strongest
    // linked session was started from a project, the PR belongs to that project whatever its branch is called.
    const lead = projects.some((x) => x.sessions.length) ? sessionsFor(p, state.clones, state.sessions)[0] : null;
    const pj = projectFor(keysOf(p), projects, jira) || (lead && projects.find((x) => x.sessions.includes(lead.id))) || null;
    const e = pj ? groups.get(pj.id).e : epicOf(p, jira);
    if (!groups.has(e.id)) groups.set(e.id, { e, prs: [], sessions: [], created: null });
    groups.get(e.id).prs.push(p);
  }
  if (projects.length) {
    const since = Date.now() - FLOAT_DAYS * 86400000;
    for (const s of looseSessions(d)) {
      const pj = projects.find((x) => x.sessions.includes(s.id)) || (s.lastActive > since ? projectFor(keysIn(`${s.title} ${[...s.branches].join(' ')}`), projects, jira) : null);
      if (pj) groups.get(pj.id).sessions.push(s);
    }
  }
  return [...groups.values()].sort((a, b) => (!!b.created - !!a.created) || (a.e.id.startsWith('~') - b.e.id.startsWith('~')) || b.prs.length - a.prs.length);
}
function floating(d, groups) {
  const taken = new Set((groups || []).flatMap((g) => g.sessions.map((s) => s.id))), since = Date.now() - FLOAT_DAYS * 86400000;
  return looseSessions(d).filter((s) => !taken.has(s.id) && s.lastActive > since).slice(0, 12);
}
function selectable(items) { return items.map((it, i) => (it.pr || it.project || it.session ? i : -1)).filter((i) => i >= 0); }
function current(items) { const sel = selectable(items); if (!sel.length) return null; const t = tab(); t.cursor = Math.min(Math.max(t.cursor || 0, 0), sel.length - 1); return { index: sel[t.cursor], item: items[sel[t.cursor]] }; }

const artCount = (p) => { const n = artifactsFor(p, state.clones, state.sessions).length; return [seg(' Artifacts: ', 'dim'), n ? seg(`${n} from its sessions, a lists them`, 'accent') : seg('none found in its sessions', 'dim')]; };
/** Artifacts for a whole project: the published project log first, then everything from its PRs. */
function projectArtifacts(g) {
  const found = new Map(), url = projectLogUrl(projectDir(g.e.id));
  if (url) found.set(url, { url, kind: 'Project decision log', count: Infinity, sessions: ['orchestrator'] });
  for (const p of g.prs) for (const a of artifactsFor(p, state.clones, state.sessions)) if (!found.has(a.url)) found.set(a.url, a);
  return [...found.values()].sort((a, b) => b.count - a.count);
}
const decisionCount = countDecisions;
const logLine = (p) => [seg(' Decision log: ', 'dim'), p.log ? seg(`${plural(decisionCount(p.log), 'decision', 'decisions')}, l shows it`, 'accent') : seg('none in the PR description. Run /update-decision-log in its session', 'dim')];
function detail(item, width) {
  if (!item) return [[seg('')]];
  if (item.session) {
    const s = item.session, l = liveSessions().get(s.id), st = preStage(s);
    const next = st === 'approved' ? 'Approved by you. Ready to open the pull request' : st === 'drafted' ? 'Description drafted. Review results and decision log are waiting for your approval' : 'Run /pre-pr-review in the session when the work is ready';
    return [
      [seg(' ' + s.title, 'bold')],
      [seg(' Next: ', 'dim'), seg(next, st === 'working' ? null : 'act')],
      [seg(' Where: ', 'dim'), seg(`${s.cwd}${lastBranch(s) ? `  on ${lastBranch(s)}` : ''}`)],
      [seg(' Session: ', 'dim'), seg(`${l ? `running (${l.status})` : 'not running'} · last active ${ago(s.lastActive)} · mode ${s.mode || 'unknown'}`, 'dim')],
      [seg(' Enter resumes it. No pull request is linked yet.', 'dim')],
    ];
  }
  if (item.project) {
    const g = item.project, dir = projectDir(g.e.id), log = projectLogPath(dir), lines = [];
    const counts = {}; for (const p of g.prs) counts[STAGES[stageOf(p)][0]] = (counts[STAGES[stageOf(p)][0]] || 0) + 1;
    lines.push([seg(' Project: ' + g.e.title, 'bold')]);
    lines.push([seg(' ' + Object.entries(counts).map(([k, n]) => `${n} ${k}`).join(' · '), 'dim')]);
    lines.push([seg(' Orchestrator: ', 'dim'), seg(state.sessions.some((s) => s.cwd === dir) ? 'has a session, Enter continues it' : 'Enter starts it', 'good')]);
    { const u = projectLogUrl(dir), n = projectArtifacts(g).length; lines.push([seg(' Artifacts: ', 'dim'), seg(`${n} across its PRs, a lists them${u ? ' · project log is published, o opens it' : ''}`, n ? 'accent' : 'dim')]); }
    lines.push([seg(' Decision log: ', 'dim'), fs.existsSync(log) ? seg(`written ${ago(fs.statSync(log).mtimeMs)}, l shows it`) : seg('not written yet. Ask the orchestrator for it', 'dim')]);
    return lines;
  }
  const p = item.pr, lines = [];
  if (width < NARROW) {
    for (const l of wrap(p.title, width - 2, 2)) lines.push([seg(' ' + l, 'bold')]);
    lines.push([seg(` ${p.repo} #${p.number}`, 'accent')]);
    const step = item.kind === 'mine' ? nextStep(p) : item.kind === 'toReview' ? `Review requested by ${p.author}` : `Their last review: ${(p.theirReview?.state || 'unknown').toLowerCase().replace('_', ' ')}`;
    lines.push([seg(' Next: ', 'dim'), seg(step, item.kind === 'reviewed' ? null : 'act')]);
    const ci = p.ci === 'SUCCESS' ? seg('CI passing', 'good') : p.ci === 'FAILURE' || p.ci === 'ERROR' ? seg('CI failing', 'bad') : seg(p.ci ? 'CI running' : 'no CI', 'dim');
    lines.push([seg(` opened ${ago(Date.parse(p.createdAt))}  +${p.additions} -${p.deletions}  `, 'dim'), ci]);
    lines.push([seg(' Branch: ', 'dim'), seg(p.head)]);
    const tk = keysOf(p).map((k) => (jira.issues[k] ? `${k} ${jira.issues[k].summary}` : k)).join(' · ') || 'none found';
    wrap(`Tickets: ${tk}`, width - 2, 2).forEach((l) => lines.push([seg(' ' + l)]));
    const ss = sessionsFor(p, state.clones, state.sessions);
    lines.push([seg(' Sessions: ', 'dim'), ss.length ? seg(`${ss.length} linked`, 'good') : seg('none linked', 'dim')]);
    lines.push(logLine(p));
    lines.push(artCount(p));
    return lines;
  }
  lines.push([seg(' ' + p.title, 'bold'), seg(`   ${p.repo} #${p.number}`, 'accent')]);
  const ci = p.ci === 'SUCCESS' ? seg('CI passing', 'good') : p.ci === 'FAILURE' || p.ci === 'ERROR' ? seg('CI failing', 'bad') : seg(p.ci ? 'CI running' : 'no CI', 'dim');
  const step = item.kind === 'mine' ? nextStep(p) : item.kind === 'toReview' ? `Review requested by ${p.author}` : `Their last review: ${(p.theirReview?.state || 'unknown').toLowerCase().replace('_', ' ')}`;
  lines.push([seg(' Next: ', 'dim'), seg(step, item.kind === 'reviewed' ? null : 'act'), seg(`   opened ${ago(Date.parse(p.createdAt))}   +${p.additions} -${p.deletions} in ${plural(p.changedFiles, 'file', 'files')}   `, 'dim'), ci]);
  lines.push([seg(' Branch: ', 'dim'), seg(`${p.head} -> ${p.base}`)]);
  const tickets = keysOf(p).map((k) => (jira.issues[k] ? `${k} ${jira.issues[k].summary} (${jira.issues[k].status})` : jira.epics[k] ? `${k} ${jira.epics[k].summary} (epic)` : k));
  lines.push([seg(' Tickets: ', 'dim'), seg(tickets.join(' · ') || 'none found')]);
  const ss = sessionsFor(p, state.clones, state.sessions);
  if (ss.length) lines.push([seg(' Sessions: ', 'dim'), seg(`${ss[0].title}`, 'good'), seg(` · ${why(ss[0])} · ${ago(ss[0].lastActive)}${ss.length > 1 ? ` · +${ss.length - 1} more` : ''}   Enter resumes`, 'dim')]);
  else if (state.clones.has(p.repo.toLowerCase())) lines.push([seg(' Sessions: ', 'dim'), seg('none linked to this PR. n starts one in the local clone', 'dim')]);
  else lines.push([seg(' Sessions: ', 'dim'), seg('repo is not cloned locally', 'dim')]);
  lines.push(logLine(p));
  lines.push(artCount(p));
  return lines;
}

// ---------- rendering ----------
function frame(cols, rows) {
  const out = [], t = tab();
  const stamp = t?.data ? `updated ${ago(t.data.fetchedAt)}${t.status === 'loading' ? ' · refreshing' : ''}` : '';
  const fs_ = flowInstalled();
  out.push(fit([seg(' Review Home', 'bold'), ...(fs_ ? [] : [seg('  review flow not installed: run npm run setup', 'act')]), seg('  ' + (state.clones.size ? `${state.sessions.length} local sessions` : ''), 'dim'), seg('   ' + stamp, 'dim')], cols));
  const tabs = [seg(' ')];
  state.tabs.forEach((x, i) => tabs.push(seg(` ${i + 1} ${x.login === state.me ? 'Me' : x.login} `, i === state.active ? '7' : 'dim'), seg(' ')));
  tabs.push(seg(' p add developer', 'dim'));
  out.push(fit(tabs, cols));
  out.push(fit([seg('─'.repeat(cols), 'dim')], cols));
  const narrow = cols < NARROW, DETAIL = narrow ? 13 : 8, bodyH = Math.max(3, rows - 3 - DETAIL - 2);

  if (state.mode === 'tickets') {
    const T = state.tickets, list = filteredTickets(), made = new Set(listProjects().map((p) => p.id));
    out.push(fit([seg(' New project from a Jira ticket assigned to you: ', 'bold'), seg(T.filter), seg('▏', 'accent')], cols));
    out.push(fit([seg(T.error ? `  ${T.error}` : T.loading ? `  Asking Jira through Claude, about ten seconds…${T.all.length ? ' (showing the last list meanwhile)' : ''}` : '  Pick an epic to cover all its tickets, or a single ticket.', T.error ? 'bad' : 'dim')], cols));
    T.idx = Math.min(Math.max(T.idx, 0), Math.max(0, list.length - 1));
    const h = rows - 6, start = Math.max(0, Math.min(T.idx - Math.floor(h / 2), list.length - h));
    list.slice(start, start + h).forEach((t, i) => out.push(fit([seg(`  ${pad(t.key, 10)} ${pad(t.type, 7)} ${pad(t.status, 12)} ${pad(t.summary, Math.max(20, cols - 62))} ${pad(made.has(t.key) ? 'already a project' : t.parentSummary ? `in ${t.parentKey} ${t.parentSummary}` : '', 26)}`)], cols, start + i === T.idx)));
    if (!list.length && !T.loading && !T.error) out.push(fit([seg('  No open tickets assigned to you match.', 'dim')], cols));
    while (out.length < rows - 1) out.push(' '.repeat(cols));
    out.push(fit([seg(' type to filter   ↑↓ move   Enter create the project   Esc back', 'dim')], cols));
    return out.slice(0, rows);
  }
  if (state.mode === 'repos') {
    const P = state.repos, list = filteredRepos();
    out.push(fit([seg(P.pr ? ` New session for ${P.pr.repoShort} #${P.pr.number}, in: ` : P.project ? ` New session for ${P.project.id}, in: ` : ' New session in: ', 'bold'), seg(P.filter), seg('▏', 'accent')], cols));
    P.idx = Math.min(Math.max(P.idx, 0), Math.max(0, list.length - 1));
    const h = rows - 6, start = Math.max(0, Math.min(P.idx - Math.floor(h / 2), list.length - h));
    list.slice(start, start + h).forEach((dir, i) => out.push(fit([seg(`  ${pad(path.basename(dir), 40)} `), seg(dir, 'dim')], cols, start + i === P.idx)));
    if (!list.length) out.push(fit([seg(`  No cloned repository matches. Clones are looked for under ${(config.cloneRoots || []).join(', ')}.`, 'dim')], cols));
    while (out.length < rows - 1) out.push(' '.repeat(cols));
    out.push(fit([seg(' type to filter   ↑↓ move   Enter start a session there   Esc back', 'dim')], cols));
    return out.slice(0, rows);
  }
  if (state.mode === 'people') {
    const P = state.people, list = filteredPeople();
    out.push(fit([seg(' Add a developer: ', 'bold'), seg(P.filter), seg('▏', 'accent')], cols));
    if (P.error) out.push(fit([seg(`  ${P.error}`, 'bad')], cols));
    else if (!P.all) out.push(fit([seg('  Loading organization members…', 'dim')], cols));
    else {
      P.idx = Math.min(Math.max(P.idx, 0), Math.max(0, list.length - 1));
      const h = bodyH + DETAIL - 1, start = Math.max(0, Math.min(P.idx - Math.floor(h / 2), list.length - h));
      list.slice(start, start + h).forEach((l, i) => out.push(fit([seg(`  ${l}`)], cols, start + i === P.idx)));
      if (!list.length) out.push(fit([seg('  No match.', 'dim')], cols));
    }
    while (out.length < rows - 1) out.push(' '.repeat(cols));
    out.push(fit([seg(' type to filter   ↑↓ move   Enter open their page   Esc back', 'dim')], cols));
    return out.slice(0, rows);
  }
  if (state.mode === 'ready') {
    const R = state.ready, p = R.pr, ok = (b) => (b ? seg(' ✓ ', 'good') : seg(' ! ', 'act'));
    out.push(fit([seg(` Ready for review: ${p.repoShort} #${p.number}`, 'bold')], cols));
    out.push(fit([seg(' ' + p.title, 'dim')], cols));
    out.push(' '.repeat(cols));
    out.push(fit([ok(true), seg(p.isDraft ? 'Draft: will be marked ready for review' : 'Already marked ready; this only requests the review')], cols));
    out.push(fit([ok(p.log), seg(p.log ? `Decision log: ${plural(decisionCount(p.log), 'decision', 'decisions')}` : 'No decision log. Run /update-decision-log in the PR session first, or go ahead without one')], cols));
    out.push(fit([ok(p.ci !== 'FAILURE' && p.ci !== 'ERROR'), seg(p.ci === 'SUCCESS' ? 'CI passing' : p.ci === 'FAILURE' || p.ci === 'ERROR' ? 'CI is failing' : p.ci ? 'CI still running' : 'No CI on this PR')], cols));
    if (p.requested.length) out.push(fit([seg('   Already requested: ' + p.requested.join(', '), 'dim')], cols));
    out.push(' '.repeat(cols));
    out.push(fit([seg(' Suggested reviewers', 'bold'), seg('  best first: close to these files, and not buried in reviews', 'dim')], cols));
    if (R.error) out.push(fit([seg(`  ${R.error}`, 'bad')], cols));
    else if (!R.list) out.push(fit([seg('  Working out who is close to this code and how busy they are…', 'dim')], cols));
    else if (!R.list.length) out.push(fit([seg('  Nobody else has merged or reviewed work in this repo recently.', 'dim')], cols));
    else R.list.forEach((x, i) => {
      const near = x.related ? `${plural(x.related, 'related PR', 'related PRs')} (wrote ${x.wrote}, reviewed ${x.reviewed})` : 'active in the repo, not these files';
      const busy = x.waiting ? `${plural(x.waiting, 'review', 'reviews')} waiting, ${x.waitingLines} lines` : 'no reviews waiting';
      out.push(fit([seg(`  ${pad(x.login, 22)} ${pad(near, cols < NARROW ? 0 : 44)} ${busy}`)], cols, i === R.idx));
    });
    while (out.length < rows - 1) out.push(' '.repeat(cols));
    const pickd = R.list?.[R.idx];
    out.push(fit(R.busy ? [seg(' Working…', 'act')] : R.confirm && pickd ? [seg(` ${p.isDraft ? 'Mark ready and request' : 'Request'} a review from ${pickd.login}? This notifies them.  y yes   any other key cancels`, 'act')] : [seg(' ↑↓ move   Enter choose   Esc back', 'dim')], cols));
    return out.slice(0, rows);
  }
  if (state.mode === 'arts') {
    const A = state.arts, h = rows - 6, start = Math.max(0, Math.min(A.idx - Math.floor(h / 2), A.list.length - h));
    out.push(fit([seg(` Artifacts for ${A.title}`, 'bold'), seg(`  ${A.list.length}, most mentioned first`, 'dim')], cols));
    out.push(fit([seg(' Links found in the linked sessions. A session that touched several PRs shows up under each.', 'dim')], cols));
    A.list.slice(start, start + h).forEach((a, i) => out.push(fit([seg(`  ${pad(a.kind, 21)} ${pad(a.url.replace('https://', ''), Math.max(20, cols - 60))} ${pad(a.sessions[0] + (a.sessions.length > 1 ? ` +${a.sessions.length - 1}` : ''), 34)}`)], cols, start + i === A.idx)));
    while (out.length < rows - 1) out.push(' '.repeat(cols));
    out.push(fit([seg(state.msg ? ' ' + state.msg : ' ↑↓ move   Enter open in browser   Esc back', state.msg ? 'act' : 'dim')], cols));
    return out.slice(0, rows);
  }
  if (state.mode === 'pick') {
    out.push(fit([seg(` Sessions for ${state.pick.pr.repoShort} #${state.pick.pr.number}`, 'bold')], cols));
    state.pick.list.forEach((s, i) => out.push(fit([seg(`  ${pad(s.title, Math.max(20, cols - 52))} ${pad(why(s), 24)} ${pad(ago(s.lastActive), 12)} ${s.id.slice(0, 8)}`)], cols, i === state.pick.idx)));
    while (out.length < rows - 1) out.push(' '.repeat(cols));
    out.push(fit([seg(' ↑↓ move   Enter resume   Esc back', 'dim')], cols));
    return out.slice(0, rows);
  }

  const items = buildItems(t, cols), cur = current(items);
  t.scroll = t.scroll || 0;
  if (cur) { if (cur.index < t.scroll + 1) t.scroll = Math.max(0, cur.index - 3); if (cur.index >= t.scroll + bodyH) t.scroll = cur.index - bodyH + 1; }
  t.scroll = Math.max(0, Math.min(t.scroll, Math.max(0, items.length - bodyH)));
  for (let i = 0; i < bodyH; i++) { const it = items[t.scroll + i]; out.push(it ? fit(it.line, cols, cur && t.scroll + i === cur.index) : ' '.repeat(cols)); }
  out.push(fit([seg('─'.repeat(cols), 'dim')], cols));
  const dl = detail(cur?.item, cols);
  for (let i = 0; i < DETAIL - 1; i++) out.push(fit(dl[i] || [], cols));
  while (out.length < rows - 1) out.push(' '.repeat(cols));
  out.push(fit(state.confirm ? [seg(` ${state.confirm.text}   y yes   any other key cancels`, 'act')] : state.msg ? [seg(' ' + state.msg, 'act')] : [seg(narrow ? ' ↑↓ Enter s stack d diff l log a arts m ready n new P proj' : ` ↑↓ move   ←→ tab   Enter open session${process.env.TMUX ? '   s open alongside' : ''}   d diff   l decision log   a artifacts   m mark ready   n new session   P new project   x shut down   X end   h hide   o browser   p people   w close tab   r refresh   q quit`, 'dim')], cols));
  return out.slice(0, rows);
}

let live = false;
let flowOk = null;
function flowInstalled() { if (flowOk === null) { try { const st = flowStatus(); flowOk = st.hook && st.skills.every((s) => s.linked); } catch { flowOk = true; } } return flowOk; }
function render() {
  if (!live) return;
  const cols = process.stdout.columns || 100, rows = process.stdout.rows || 30;
  process.stdout.write('\x1b[H' + frame(cols, rows).join('\n'));
}

// ---------- data ----------
function refreshLocal() { state.clones = findClones(config.cloneRoots || []); state.sessions = scanSessions(); }
async function load(t) {
  t.status = 'loading'; render();
  try { t.data = await fetchPerson(t.login, config.org); t.status = 'ok'; t.error = null; } catch (e) { t.status = 'error'; t.error = e.message; }
  render();
}
function openTab(login) {
  let i = state.tabs.findIndex((x) => x.login.toLowerCase() === login.toLowerCase());
  if (i === -1) { state.tabs.push({ login, status: 'loading', data: null, cursor: 0, scroll: 0 }); i = state.tabs.length - 1; load(state.tabs[i]); }
  state.active = i;
}
function filteredRepos() {
  const f = state.repos.filter.toLowerCase(), first = state.repos.first;
  return [...new Set([...state.clones.values()].flat())].filter((d) => path.basename(d).toLowerCase().includes(f))
    .sort((a, b) => ((b === first) - (a === first)) || path.basename(a).localeCompare(path.basename(b)));
}
function filteredTickets() { const f = state.tickets.filter.toLowerCase(); return state.tickets.all.filter((t) => `${t.key} ${t.summary} ${t.parentSummary || ''}`.toLowerCase().includes(f)); }
function filteredPeople() { const P = state.people, f = P.filter.toLowerCase(); return (P.all || []).filter((l) => l.toLowerCase().includes(f)); }

// ---------- sessions ----------
function enterScreen() { process.stdout.write('\x1b[?1049h\x1b[?25l'); process.stdin.setRawMode(true); process.stdin.resume(); live = true; }
function leaveScreen() { live = false; process.stdin.setRawMode(false); process.stdout.write('\x1b[?25h\x1b[?1049l'); }
const tm = (...a) => execFileSync('tmux', a, { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const HOME_PANE = process.env.TMUX_PANE;
// Inside tmux: name the home window and show how to move between the home pane and the sessions.
function tmuxSetup() {
  if (!process.env.TMUX) return;
  const t = (...a) => { try { tm(...a); } catch {} };
  t('rename-window', '-t', HOME_PANE, 'home');
  t('set', 'status-position', 'top');
  // Make the focused pane obvious: a labelled header on every pane, highlighted on the active one, and a bright border.
  const name = '#{?@rh,#{@rh},home}';
  t('set', '-w', '-t', HOME_PANE, 'pane-border-status', 'top');
  t('set', '-w', '-t', HOME_PANE, 'pane-border-format', `#{?pane_active,#[reverse bold] ▶ ${name} · ACTIVE ,#[dim] ${name} }#[default]`);
  t('set', '-w', '-t', HOME_PANE, 'pane-border-lines', 'heavy');
  t('set', '-w', '-t', HOME_PANE, 'pane-active-border-style', 'fg=brightgreen bold');
  t('set', '-w', '-t', HOME_PANE, 'pane-border-style', 'fg=colour240');
  t('set', 'status-left', ' ');
  // Ctrl+] with no prefix: jump to the home pane, or back to the pane you came from.
  t('bind', '-n', 'C-]', 'if', '-F', `#{==:#{pane_id},${HOME_PANE}}`, 'last-pane', `select-pane -t ${HOME_PANE}`);
  t('set', 'status-right', ' Ctrl+] home <-> session | Ctrl+b z zoom pane ');
  t('set', 'status-right-length', '80');
}
/**
 * Show a session next to the home pane. Each session pane is tagged with @rh = its name.
 * Only panes in this home page's own tmux session are considered, so two home pages never touch each other's panes.
 * One session is docked at a time; the others keep running in background windows and are
 * swapped back in when asked for. With stack, the session is added under the docked ones.
 */
function dock(args, cwd, name, stack) { // args: the command to run, as argv
  const homeWin = tm('display', '-p', '-t', HOME_PANE, '#{window_id}');
  const panes = tm('list-panes', '-s', '-t', HOME_PANE, '-F', '#{pane_id}\t#{window_id}\t#{@rh}').split('\n').map((l) => l.split('\t')).filter((x) => x[2]);
  const target = panes.find((x) => x[2] === name), docked = panes.filter((x) => x[1] === homeWin);
  if (target && target[1] === homeWin) { tm('select-pane', '-t', target[0]); return 'already open, moved to it'; }
  if (!stack) for (const d of docked) tm('break-pane', '-d', '-s', d[0], '-n', d[2]);
  const where = stack && docked.length ? ['-v', '-t', docked[docked.length - 1][0]] : ['-h', '-t', HOME_PANE, '-l', '70%'];
  if (target) { tm('join-pane', ...where, '-s', target[0]); return 'brought back'; }
  const id = tm('split-window', ...where, '-c', cwd, '-P', '-F', '#{pane_id}', ...args);
  tm('set', '-p', '-t', id, '@rh', name);
  return 'opened';
}
/** The tmux pane a session or diff was opened in from here, if it is still open. */
function paneFor(name) {
  if (!process.env.TMUX) return null;
  try { return tm('list-panes', '-s', '-t', HOME_PANE, '-F', '#{pane_id}\t#{@rh}').split('\n').map((l) => l.split('\t')).find((x) => x[1] === name)?.[0] || null; } catch { return null; }
}
function runClaude(args, cwd, name, stack) { return runIn(['claude', ...args], cwd, name, stack); }
function runIn(argv, cwd, name, stack) {
  if (process.env.TMUX) {
    try { state.msg = `${name}: ${dock(argv, cwd, name, stack)}`; }
    catch (e) { state.msg = `tmux failed: ${(e.stderr?.toString() || e.message).split('\n')[0]}`; }
    return;
  }
  leaveScreen();
  process.stdin.pause();
  const r = spawnSync(argv[0], argv.slice(1), { cwd, stdio: 'inherit' });
  enterScreen();
  state.msg = r.error ? `Could not start ${argv[0]}: ${r.error.message}` : 'Back. Not in tmux, so it ran in this terminal.';
  refreshLocal();
}
const windowName = (p) => `rh-${p.repoShort}-${p.number}`.replace(/[^A-Za-z0-9_-]/g, '-');
function resume(s, p, stack) { if (!fs.existsSync(s.cwd)) { state.msg = `Session directory is gone: ${s.cwd}`; return; } runClaude(['--resume', s.id], s.cwd, p ? windowName(p) : `s-${s.id.slice(0, 8)}`, stack); }

// ---------- input ----------
function onKey(k) {
  state.msg = state.mode === 'list' ? '' : state.msg;
  if (state.confirm) { const c = state.confirm; state.confirm = null; if (k === 'y') c.yes(); return render(); }
  if (k === '\x03') return quit();
  if (state.mode === 'tickets') {
    const T = state.tickets, list = filteredTickets();
    if (k === '\x1b') state.mode = 'list';
    else if (k === '\x1b[A') T.idx--;
    else if (k === '\x1b[B') T.idx++;
    else if (k === '\r') {
      const t = list[T.idx];
      if (t) {
        if (!listProjects().some((p) => p.id === t.key)) saveProject({ id: t.key, title: `${t.key} ${t.summary}`, description: t.parentSummary ? `Part of ${t.parentKey} ${t.parentSummary}.` : '', keys: [t.key], sessions: [] });
        state.mode = 'list'; tab().cursor = 0; tab().scroll = 0;
        state.msg = `Project ${t.key} created. Enter opens its orchestrator, n starts a session for it.`;
      }
    }
    else if (k === '\x7f') { T.filter = T.filter.slice(0, -1); T.idx = 0; }
    else if (k.length === 1 && k >= ' ') { T.filter += k; T.idx = 0; }
    return render();
  }
  if (state.mode === 'repos') {
    const P = state.repos, list = filteredRepos();
    if (k === '\x1b') state.mode = 'list';
    else if (k === '\x1b[A') P.idx--;
    else if (k === '\x1b[B') P.idx++;
    else if (k === '\r') {
      if (list[P.idx]) {
        state.mode = 'list';
        // A session started for a project gets a known id, so it can be listed under the project from the start.
        const id = randomUUID(), pj = P.project;
        if (pj) saveProject({ ...pj, sessions: [...pj.sessions, id] });
        // From a PR row the session is told which PR it is for, and takes the PR's pane name (so x on the row
        // shuts it down) unless another session for that PR already has it.
        const name = P.pr && !paneFor(windowName(P.pr)) ? windowName(P.pr) : `s-${id.slice(0, 8)}`;
        runClaude(['--session-id', id, ...(pj ? ['-n', pj.title.slice(0, 60)] : []), ...(P.pr ? [prPrompt(P.pr, P.kind)] : [])], list[P.idx], name, false);
        if (pj) state.msg += ` · attached to ${pj.id}`;
      }
    }
    else if (k === '\x7f') { P.filter = P.filter.slice(0, -1); P.idx = 0; }
    else if (/^[\w.-]$/.test(k)) { P.filter += k; P.idx = 0; }
    return render();
  }
  if (state.mode === 'people') {
    const P = state.people, list = filteredPeople();
    if (k === '\x1b') state.mode = 'list';
    else if (k === '\x1b[A') P.idx--;
    else if (k === '\x1b[B') P.idx++;
    else if (k === '\r') { if (list[P.idx]) { openTab(list[P.idx]); state.mode = 'list'; } }
    else if (k === '\x7f') { P.filter = P.filter.slice(0, -1); P.idx = 0; }
    else if (/^[\w.-]$/.test(k)) { P.filter += k; P.idx = 0; }
    return render();
  }
  if (state.mode === 'ready') {
    const R = state.ready;
    if (R.busy) return;
    if (R.confirm) {
      R.confirm = false;
      if (k === 'y') {
        const who = R.list[R.idx].login, pr = R.pr;
        R.busy = true;
        markReady(pr, who).then(
          () => { state.msg = `Review requested from ${who} on ${pr.repoShort} #${pr.number}`; },
          (e) => { state.msg = `GitHub refused: ${e.message}`; },
        ).finally(() => { R.busy = false; state.mode = 'list'; load(tab()); });
      }
    }
    else if (k === '\x1b' || k === 'q') state.mode = 'list';
    else if (k === '\x1b[A' || k === 'k') R.idx = Math.max(0, R.idx - 1);
    else if (k === '\x1b[B' || k === 'j') R.idx = Math.min((R.list?.length || 1) - 1, R.idx + 1);
    else if (k === '\r' && R.list?.[R.idx]) R.confirm = true;
    return render();
  }
  if (state.mode === 'arts') {
    const A = state.arts;
    state.msg = '';
    if (k === '\x1b' || k === 'q') state.mode = 'list';
    else if (k === '\x1b[A' || k === 'k') A.idx = Math.max(0, A.idx - 1);
    else if (k === '\x1b[B' || k === 'j') A.idx = Math.min(A.list.length - 1, A.idx + 1);
    else if (k === '\r' && A.list[A.idx]) { openUrl(A.list[A.idx].url); state.msg = `Opened ${A.list[A.idx].kind} in the browser`; }
    return render();
  }
  if (state.mode === 'pick') {
    const K = state.pick;
    if (k === '\x1b' || k === 'q') state.mode = 'list';
    else if (k === '\x1b[A' || k === 'k') K.idx = Math.max(0, K.idx - 1);
    else if (k === '\x1b[B' || k === 'j') K.idx = Math.min(K.list.length - 1, K.idx + 1);
    else if (k === '\r') { state.mode = 'list'; resume(K.list[K.idx], K.pr, K.stack); }
    return render();
  }
  const t = tab(), items = buildItems(t, process.stdout.columns || 100), cur = current(items), p = cur?.item.pr, proj = cur?.item.project;
  if (k === 'q') return quit();
  else if (k === '\x1b[A' || k === 'k') t.cursor = (t.cursor || 0) - 1;
  else if (k === '\x1b[B' || k === 'j') t.cursor = (t.cursor || 0) + 1;
  else if (k === '\x1b[C' || k === '\t') state.active = (state.active + 1) % state.tabs.length;
  else if (k === '\x1b[D') state.active = (state.active - 1 + state.tabs.length) % state.tabs.length;
  else if (/^[1-9]$/.test(k) && state.tabs[+k - 1]) state.active = +k - 1;
  else if (k === 'r') { refreshLocal(); load(t); }
  else if (k === 'x' && (p || cur?.item.session)) {
    // Shut down what is running for this row. Nothing is removed from the list and transcripts are kept.
    const s = cur.item.session, name = p ? windowName(p) : `s-${s.id.slice(0, 8)}`, label = p ? `${p.repoShort} #${p.number}` : `"${s.title.slice(0, 40)}"`;
    const pane = paneFor(name), live = s ? liveSessions().get(s.id) : null;
    if (pane) state.confirm = { text: `Shut down the session for ${label}? Its pane closes. It can be resumed later.`, yes: () => { try { tm('kill-pane', '-t', pane); state.msg = `Shut down ${label}.`; } catch (e) { state.msg = `tmux failed: ${e.message.split('\n')[0]}`; } } };
    // Only for the exact session on the row: a PR's linked sessions are a looser match, so those are never stopped by process.
    else if (live) state.confirm = { text: `${label} is running in another terminal (process ${live.pid}). Stop it there? It can be resumed later.`, yes: () => { try { process.kill(live.pid, 'SIGTERM'); state.msg = `Asked ${label} to stop.`; } catch (e) { state.msg = `Could not stop it: ${e.message}`; } } };
    else state.msg = p ? 'No session for this PR is open in a pane from here.' : 'That session is not running.';
  }
  else if (k === 'X' && cur?.item.session) {
    // End a PR-less session for good as far as this page goes: stop it if it is running, and drop it from the list.
    const s = cur.item.session, pane = paneFor(`s-${s.id.slice(0, 8)}`), live = liveSessions().get(s.id), label = `"${s.title.slice(0, 40)}"`;
    state.confirm = {
      text: `End ${label}? ${pane ? 'Its pane closes and it' : live ? `It is stopped (process ${live.pid}) and` : 'It'} leaves the list. The transcript stays on disk.`,
      yes: () => {
        try { if (pane) tm('kill-pane', '-t', pane); else if (live) process.kill(live.pid, 'SIGTERM'); } catch { /* already gone */ }
        setHidden(s.id, true);
        state.msg = `Ended ${label}. H shows ended sessions; h on one brings it back.`;
      },
    };
  }
  else if (k === 'X') state.msg = 'X ends a session that has no PR. On a PR, x shuts its session down.';
  else if (k === 'h' && cur?.item.session) {
    const s = cur.item.session;
    if (hidden.has(s.id)) { setHidden(s.id, false); state.msg = 'Back in the list.'; }
    else { setHidden(s.id, true); state.msg = 'Hidden from the list (it is not shut down). H shows hidden sessions; h on one brings it back.'; }
  }
  else if (k === 'H') { state.showHidden = !state.showHidden; state.msg = state.showHidden ? 'Showing hidden sessions too.' : 'Hidden sessions are hidden again.'; }
  else if (k === 'w') { if (t.login === state.me) state.msg = 'Your own tab stays open.'; else { state.tabs.splice(state.active, 1); state.active = Math.max(0, state.active - 1); } }
  else if (k === 'p') {
    state.mode = 'people'; state.people.filter = ''; state.people.idx = 0;
    if (!config.org) state.people.error = 'Set "org" in config.json to pick people from your GitHub organization.';
    else if (!state.people.all) orgMembers(config.org).then((l) => { state.people.all = l; state.people.error = null; render(); }, (e) => { state.people.error = e.message; render(); });
  }
  else if (k === '\r' && proj) {
    const dir = writeProject({ epic: proj.e, prs: proj.prs, loose: proj.sessions, clones: state.clones, sessions: state.sessions, live: liveSessions(), jira, nextStep });
    const name = `proj-${path.basename(dir)}`;
    runClaude(state.sessions.some((s) => s.cwd === dir) ? ['--continue'] : ['-n', `${proj.e.title} orchestrator`], dir, name, false);
  }
  else if (k === 'l' && (p || proj)) {
    let file = null;
    if (proj) { file = projectLogPath(projectDir(proj.e.id)); if (!fs.existsSync(file)) file = null; }
    else if (p.log) {
      // The log comes from the PR description; put it in a file so it can be paged.
      const dir = path.join(os.homedir(), '.cache', 'review-home', 'logs');
      fs.mkdirSync(dir, { recursive: true });
      file = path.join(dir, `${windowName(p).slice(3)}.md`);
      fs.writeFileSync(file, `${p.repo} #${p.number}: ${p.title}\n${p.url}\n\n${plainLog(p.log)}\n`);
    }
    if (!file) state.msg = proj ? 'No project log yet. Press Enter and ask the orchestrator to write it.' : 'No decision log in this PR description. Run /update-decision-log in its session.';
    else runIn(['less', file], process.env.HOME, `log-${path.basename(file, '.md')}`.replace(/[^A-Za-z0-9_-]/g, '-'), false);
  }
  else if ((k === '\r' || k === 's') && cur?.item.session) resume(cur.item.session, null, k === 's');
  else if (k === 'n' || k === 'N') {
    // New session in any repo. The selected PR's repo is offered first; on a project you created, the session is attached to it.
    const g = proj || t.data && groupsFor(t.data, t.login === state.me).find((x) => (p && x.prs.includes(p)) || (cur?.item.session && x.sessions.includes(cur.item.session)));
    state.mode = 'repos';
    state.repos = { filter: '', idx: 0, project: g?.created ? listProjects().find((x) => x.id === g.created.id) : null, first: p ? (state.clones.get(p.repo.toLowerCase()) || [])[0] : cur?.item.session?.cwd, pr: p || null, kind: p ? cur.item.kind : null };
  }
  else if (k === 'P') {
    const T = state.tickets;
    state.mode = 'tickets'; T.filter = ''; T.idx = 0; T.error = null; T.loading = true;
    fetchMyTickets(config.jira?.cloudId).then((l) => { T.all = l; mergeTickets(jira, l); }, (e) => { T.error = e.message; }).finally(() => { T.loading = false; render(); });
  }
  else if (k === 'D' && proj?.created) {
    const pj = proj.created;
    state.confirm = { text: `Remove the project ${pj.id}? Its PRs and sessions go back to the normal lists. Its folder and logs are kept.`, yes: () => { removeProject(pj.id); state.msg = `Project ${pj.id} removed.`; } };
  }
  else if (k === 'a' && (p || proj)) {
    const list = proj ? projectArtifacts(proj) : artifactsFor(p, state.clones, state.sessions);
    if (!list.length) state.msg = 'No artifact or document links found in the linked sessions.';
    else { state.mode = 'arts'; state.arts = { list, idx: 0, title: proj ? proj.e.title : `${p.repoShort} #${p.number}` }; }
  }
  else if (k === 'o' && proj) {
    const u = projectLogUrl(projectDir(proj.e.id));
    if (u) { openUrl(u); state.msg = 'Opened the published project log'; } else state.msg = 'The project log is not published yet. Ask the orchestrator to publish it.';
  }
  else if (k === 'm' && p) {
    if (cur.item.kind !== 'mine' || t.login !== state.me) state.msg = 'You can only mark your own pull requests ready.';
    else {
      const R = state.ready = { pr: p, list: null, idx: 0, error: null, confirm: false, busy: false };
      state.mode = 'ready';
      suggestReviewers(p, state.me, config.org).then((l) => { R.list = l; render(); }, (e) => { R.error = e.message; render(); });
    }
  }
  else if (k === 'd' && p) {
    // The PR's diff, paged, in the side pane. PR numbers and repo names are safe to put in a shell line.
    runIn(['sh', '-c', `gh pr diff ${p.number} -R ${p.repo} --color=always | less -R`], process.env.HOME, `diff-${p.repoShort}-${p.number}`.replace(/[^A-Za-z0-9_-]/g, '-'), false);
  }
  else if (k === 'o' && p) { openUrl(p.url); state.msg = `Opened ${p.repoShort} #${p.number} in the browser`; }
  else if ((k === '\r' || k === 's') && p) {
    const ss = sessionsFor(p, state.clones, state.sessions), stack = k === 's';
    if (!ss.length) state.msg = 'No local session is linked to this PR. Press n to start one.';
    else if (ss.length === 1) resume(ss[0], p, stack);
    else { state.mode = 'pick'; state.pick = { list: ss, idx: 0, pr: p, stack }; }
  }
  render();
}
function quit() { if (live) leaveScreen(); if (process.env.TMUX) { try { tm('unbind', '-n', 'C-]'); } catch {} } process.exit(0); }

// ---------- start ----------
async function main() {
  refreshLocal();
  try { state.me = await whoami(); } catch (e) { console.error(`GitHub CLI is not ready: ${e.message}\nRun "gh auth login" and try again.`); process.exit(1); }
  state.tabs.push({ login: state.me, status: 'loading', data: null, cursor: 0, scroll: 0 });
  if (DUMP) {
    const also = (flag('--people') || '').split(',').filter(Boolean);
    for (const l of also) state.tabs.push({ login: l, status: 'loading', data: null, cursor: 0, scroll: 0 });
    await Promise.all(state.tabs.map(load));
    if (flag('--tab')) state.active = +flag('--tab') - 1;
    tab().cursor = +(flag('--cursor') || 0);
    console.log(frame(+(flag('--cols') || 130), +(flag('--rows') || 44)).join('\n'));
    return;
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) { console.error('review-home needs an interactive terminal. Use --dump to print one frame.'); process.exit(1); }
  tmuxSetup();
  enterScreen();
  process.stdin.setEncoding('utf8');
  // Fast typing and pastes arrive as one chunk, so split it into single keys and escape sequences.
  process.stdin.on('data', (chunk) => { for (const k of chunk.match(/\x1b\[[0-9;]*[A-Za-z~]|\x1b|[\s\S]/g) || []) onKey(k); });
  process.stdout.on('resize', render);
  process.on('SIGTERM', quit);
  render();
  load(tab());
  setInterval(() => { refreshLocal(); load(tab()); }, Math.max(1, config.refreshMinutes || 5) * 60000);
}
main();
