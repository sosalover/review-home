import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stageOf } from './github.mjs';
import { sessionsFor } from './sessions.mjs';
import { keysOf } from './jira.mjs';

const slug = (s) => s.replace(/[^A-Za-z0-9_-]/g, '-').replace(/^-+/, '') || 'project';
export const projectDir = (epicId) => path.join(os.homedir(), '.review-home', 'projects', slug(epicId));
export const projectLogPath = (dir) => path.join(dir, 'decisions', 'PROJECT.md');
/** The published project log's link, if the orchestrator has published one. */
export function projectLogUrl(dir) { try { return fs.readFileSync(path.join(dir, 'decisions', 'PROJECT.url'), 'utf8').trim().split(/\s/)[0] || null; } catch { return null; } }

const INSTRUCTIONS = (title) => `# Orchestrator for ${title}

You are the orchestrator for this project. You do not write product code yourself. You keep track of
the project's pull requests and the Claude Code sessions working on them, answer questions about the
project as a whole, keep the decision logs, and coordinate the PR sessions.

BRIEF.md in this folder is the current state: pull requests, tickets, and the sessions linked to each
one. The Review Home app rewrites it each time this session is opened from the home page. Read it at the
start and again whenever you are asked for status. For anything fresher, use \`gh pr view\` and \`gh pr diff\`.

## Reaching the PR sessions

1. **Read.** Each session's transcript path is in BRIEF.md. Transcripts are large JSONL files: search
   them with grep for what you need, never read one whole.
2. **Ask.** To ask a session something with its full context, without changing it, run from that
   session's directory:
   \`claude -p --resume <session-id> --fork-session "<question>"\`
   The fork answers and the original session is untouched. Use this for "why did you do X" questions.
3. **Message a running session.** Use ListAgents to find it by the name shown in BRIEF.md and SendMessage
   to send it an instruction or question. Rules:
   - Only message a session that BRIEF.md lists as running.
   - If its permission mode is \`auto\`, you may send without asking the user. Check the mode again right
     before sending, because BRIEF.md can be stale:
     \`grep -o '"permissionMode":"[A-Za-z]*"' <transcript> | tail -1\`
   - If the mode is anything else, or you cannot tell, show the user the message and wait for a yes.
   - Tell the user what you sent and to which session.
   - Never tell a session to push, merge, or delete anything unless the user asked for exactly that.

## Decision logs

Each pull request's decision log lives in its PR description, written by the /update-decision-log
skill. BRIEF.md says which PRs have one. A log is for a human reviewer who will read it instead of the diff.

- The best author of a PR's log is the session that did the work. If that session is running, message
  it (rules above) and ask it to run /update-decision-log for the PR.
- If no linked session is running, run /update-decision-log <pr-url> yourself. You were not in the
  working session, so first gather the decisions from the linked transcripts (search them, and ask
  forked sessions where the reason is unclear). A session can cover several PRs: keep only the
  decisions that show up in this PR's diff.
- The project log is decisions/PROJECT.md in this folder. It has no pull request, so it stays here.
  It holds the decisions that span pull requests, then one line per PR: its link, how many decisions
  its log has, and anything it lists under "Not explained". Rebuild it from the PR logs
  (\`node ~/.claude/skills/update-decision-log/decision-log.mjs read <pr-url>\`) when asked.
- When the user asks you to publish the project log, publish decisions/PROJECT.md as an artifact page
  with your artifact publishing tool, and write its link, alone on one line, to decisions/PROJECT.url.
  If that file already has a link, publish a new version of that artifact instead of a new one. The
  page starts private; sharing it is the user's step. The home page shows the link from that file.
`;

const PROJECTS = path.join(os.homedir(), '.review-home', 'projects');
/** Projects you created (P on the home page): one project.json per folder. */
export function listProjects(root = PROJECTS) {
  let dirs = [];
  try { dirs = fs.readdirSync(root); } catch { return []; }
  return dirs.map((d) => { try { return JSON.parse(fs.readFileSync(path.join(root, d, 'project.json'), 'utf8')); } catch { return null; } })
    .filter((p) => p && p.id && Array.isArray(p.keys)).map((p) => ({ description: '', sessions: [], ...p }));
}
export function saveProject(p, root = PROJECTS) {
  const dir = path.join(root, slug(p.id));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify(p, null, 2) + '\n');
}
/** Forget a project. Its folder, brief and decision log are left where they are. */
export function removeProject(id, root = PROJECTS) { try { fs.unlinkSync(path.join(root, slug(id), 'project.json')); } catch { /* already gone */ } }
/** The created project a set of Jira keys belongs to: one of its keys directly, or a ticket whose parent is one. */
export function projectFor(keys, projects, jira) {
  return projects.find((p) => keys.some((k) => p.keys.includes(k) || p.keys.includes(jira.issues[k]?.epic))) || null;
}

/** Write the project folder the orchestrator session runs in. Returns the folder. */
export function writeProject({ epic, prs, clones, sessions, live, jira, nextStep, loose = [] }) {
  const dir = projectDir(epic.id);
  fs.mkdirSync(path.join(dir, 'decisions'), { recursive: true });
  const when = (ms) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
  const out = [`# ${epic.title}`, '', epic.description || '', '', `Written by Review Home at ${when(Date.now())}.`, '', `## Pull requests (${prs.length})`, ''];
  for (const p of prs) {
    out.push(`### ${p.repo} #${p.number}: ${p.title}`, '');
    out.push(`- URL: ${p.url}`);
    out.push(`- Stage: ${stageOf(p)}. Next step: ${nextStep(p)}`);
    out.push(`- Branch: ${p.head} -> ${p.base}. Size: +${p.additions} -${p.deletions} in ${p.changedFiles} files. CI: ${p.ci || 'none'}`);
    const tickets = keysOf(p).map((k) => (jira.issues[k] ? `${k} ${jira.issues[k].summary} (${jira.issues[k].status})` : k));
    out.push(`- Tickets: ${tickets.join('; ') || 'none found'}`);
    out.push(`- Local clone: ${(clones.get(p.repo.toLowerCase()) || []).join(', ') || 'not cloned'}`);
    out.push(`- Decision log in the PR description: ${p.log ? `yes, ${(p.log.match(/^### \d+\./gm) || []).length} decisions` : 'not written yet'}`);
    const ss = sessionsFor(p, clones, sessions);
    out.push(ss.length ? '- Sessions:' : '- Sessions: none linked');
    for (const s of ss) {
      const l = live.get(s.id);
      out.push(`  - "${s.title}" id ${s.id}`);
      out.push(`    - ${l ? `running as "${l.name}" (${l.status})` : 'not running'}; permission mode ${s.mode || 'unknown'}; last active ${when(s.lastActive)}`);
      out.push(`    - link: ${s.onBranch ? 'ran on this PR\'s branch' : `transcript mentions the PR ${s.mentions}x`}`);
      out.push(`    - directory: ${s.cwd}`);
      out.push(`    - transcript: ${s.file}`);
    }
    out.push('');
  }
  out.push(`## Sessions with no pull request yet (${loose.length})`, '');
  if (!loose.length) out.push('None.', '');
  for (const s of loose) {
    const l = live.get(s.id);
    out.push(`- "${s.title}" id ${s.id}`);
    out.push(`  - ${l ? `running as "${l.name}" (${l.status})` : 'not running'}; permission mode ${s.mode || 'unknown'}; last active ${when(s.lastActive)}`);
    out.push(`  - directory: ${s.cwd}${[...s.branches].length ? `, branch ${[...s.branches].pop()}` : ''}`);
    out.push(`  - transcript: ${s.file}`, '');
  }
  fs.writeFileSync(path.join(dir, 'BRIEF.md'), out.join('\n'));
  fs.writeFileSync(path.join(dir, 'CLAUDE.md'), INSTRUCTIONS(epic.title));
  return dir;
}
