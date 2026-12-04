import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const expand = (p) => (p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : p);
const CACHE = path.join(os.homedir(), '.cache', 'review-home', 'sessions-v3.json');

/** Map "owner/name" (lower case) to the local directories cloned from it. */
export function findClones(roots) {
  const map = new Map();
  for (const root of roots.map(expand)) {
    let dirs = [];
    try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { continue; }
    for (const d of dirs) {
      const dir = path.join(root, d.name);
      if (!fs.existsSync(path.join(dir, '.git'))) continue;
      try {
        const url = execFileSync('git', ['-C', dir, 'remote', 'get-url', 'origin'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
        const m = url.match(/github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/);
        if (!m) continue;
        const key = m[1].toLowerCase();
        map.set(key, [...(map.get(key) || []), dir]);
      } catch { /* no origin */ }
    }
  }
  return map;
}

const unescape = (s) => { try { return JSON.parse(`"${s}"`); } catch { return s; } };
const RE = {
  cwd: /"cwd":"((?:[^"\\]|\\.)*)"/g,
  branch: /"gitBranch":"((?:[^"\\]|\\.)*)"/g,
  title: /"(?:aiTitle|customTitle)":"((?:[^"\\]|\\.)*)"/g,
  mode: /"permissionMode":"([A-Za-z]+)"/g,
  // Things a session made or worked from that live outside the repo.
  link: /https:\/\/(?:claude\.ai\/artifact\/[\w-]+|[\w-]+\.atlassian\.net\/wiki\/spaces\/[\w~-]+\/pages\/\d+|docs\.google\.com\/(?:document|spreadsheets|presentation)\/d\/[\w-]+|(?:www\.)?figma\.com\/(?:design|file|board)\/[\w-]+|excalidraw\.com\/#json=[\w-]+,[\w-]+)/g,
  pr: /github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/g,
};

/** Read a whole transcript in chunks and pull out where it ran and which pull requests it mentions. */
function scanFile(file) {
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(4 << 20);
  const OVERLAP = 512;
  let carry = '', cwd = null, title = null, mode = null;
  const branches = new Set(), prs = {}, links = {};
  try {
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (!n) break;
      const text = carry + buf.toString('utf8', 0, n);
      // Matches that end inside the overlap are counted on the next pass instead.
      const limit = n === buf.length ? text.length - OVERLAP : text.length;
      for (const m of text.matchAll(RE.cwd)) if (m.index < limit) cwd = unescape(m[1]);
      for (const m of text.matchAll(RE.branch)) if (m.index < limit && m[1]) branches.add(unescape(m[1]));
      for (const m of text.matchAll(RE.title)) if (m.index < limit) title = unescape(m[1]);
      for (const m of text.matchAll(RE.link)) if (m.index < limit) links[m[0]] = (links[m[0]] || 0) + 1;
      for (const m of text.matchAll(RE.mode)) if (m.index < limit) mode = m[1];
      for (const m of text.matchAll(RE.pr)) if (m.index < limit) { const k = `${m[1].toLowerCase()}#${m[2]}`; prs[k] = (prs[k] || 0) + 1; }
      carry = n === buf.length ? text.slice(limit) : '';
    }
  } finally { fs.closeSync(fd); }
  return cwd ? { cwd, title: title || '(untitled session)', branches: [...branches], prs, mode, links } : null;
}

/** Claude Code sessions on this machine. Results are cached per transcript until the file changes. */
export function scanSessions() {
  const base = path.join(os.homedir(), '.claude', 'projects');
  let cache = {};
  try { cache = JSON.parse(fs.readFileSync(CACHE, 'utf8')); } catch { /* first run */ }
  const next = {}, out = [];
  let projects = [];
  try { projects = fs.readdirSync(base); } catch { return out; }
  for (const proj of projects) {
    let files = [];
    try { files = fs.readdirSync(path.join(base, proj)).filter((f) => f.endsWith('.jsonl')); } catch { continue; }
    for (const f of files) {
      const file = path.join(base, proj, f);
      try {
        const st = fs.statSync(file);
        const hit = cache[file];
        const data = hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size ? hit.data : scanFile(file);
        next[file] = { mtimeMs: st.mtimeMs, size: st.size, data };
        if (data) out.push({ id: f.slice(0, -6), file, ...data, branches: new Set(data.branches), lastActive: st.mtimeMs });
      } catch { /* unreadable transcript */ }
    }
  }
  try { fs.mkdirSync(path.dirname(CACHE), { recursive: true }); fs.writeFileSync(CACHE, JSON.stringify(next)); } catch { /* cache is optional */ }
  return out.sort((a, b) => b.lastActive - a.lastActive);
}

/**
 * Sessions linked to a pull request, strongest link first: the transcript mentions the PR's URL,
 * or the session ran in a clone of the repo on the PR's branch.
 */
export function sessionsFor(pr, clones, sessions) {
  const dirs = clones.get(pr.repo.toLowerCase()) || [];
  const key = `${pr.repo.toLowerCase()}#${pr.number}`;
  return sessions
    .map((s) => {
      const mentions = s.prs[key] || 0;
      const onBranch = s.branches.has(pr.head) && dirs.some((d) => s.cwd === d || s.cwd.startsWith(d + path.sep));
      return mentions || onBranch ? { ...s, mentions, onBranch } : null;
    })
    .filter(Boolean)
    .sort((a, b) => b.onBranch - a.onBranch || b.mentions - a.mentions || b.lastActive - a.lastActive);
}

/** Claude Code sessions running right now, by session id (from Claude Code's own registry of live processes). */
export function liveSessions() {
  const dir = path.join(os.homedir(), '.claude', 'sessions'), map = new Map();
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch { return map; }
  for (const f of files) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      process.kill(j.pid, 0); // throws when the process is gone
      map.set(j.sessionId, { name: j.name, status: j.status, pid: j.pid });
    } catch { /* stale entry */ }
  }
  return map;
}

const KINDS = [[/claude\.ai\/artifact/, 'Claude artifact'], [/atlassian\.net\/wiki/, 'Confluence page'], [/docs\.google\.com\/document/, 'Google Doc'], [/docs\.google\.com\/spreadsheets/, 'Google Sheet'], [/docs\.google\.com\/presentation/, 'Google Slides'], [/figma\.com/, 'Figma'], [/excalidraw/, 'Excalidraw']];
/** Artifact and document links found in the sessions linked to a pull request, most mentioned first. */
export function artifactsFor(pr, clones, sessions) {
  const found = new Map();
  for (const s of sessionsFor(pr, clones, sessions)) {
    for (const [url, count] of Object.entries(s.links || {})) {
      const x = found.get(url) || { url, kind: (KINDS.find(([re]) => re.test(url)) || [0, 'Link'])[1], count: 0, sessions: [] };
      x.count += count; x.sessions.push(s.title);
      found.set(url, x);
    }
  }
  return [...found.values()].sort((a, b) => b.count - a.count);
}

/**
 * The first message for a session started from a pull request row, so the session knows which PR it
 * is for (and, because it names the PR's URL, is linked to that PR on the home page from then on).
 * kind: 'mine' for your own PR, anything else for one you are reviewing.
 */
export function prPrompt(pr, kind) {
  const what = `pull request ${pr.url} ("${pr.title}", branch ${pr.head} into ${pr.base}, by ${pr.author})`;
  if (kind === 'mine') return `This session is for my ${what}. Read it with gh pr view and gh pr diff, including its review comments, and tell me in a few lines where it stands. Do not switch branches, change files or post anything until I say what to do.`;
  return `I am reviewing ${what}. Read its description first (the project context, goals and decision log, if it has them), then the diff with gh pr diff. Tell me what it does, whether the diff matches what the description says, and what you would question. Do not post comments or a review until I ask.`;
}
