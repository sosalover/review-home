import { execFile } from 'node:child_process';
import { extract } from '../skills/update-decision-log/decision-log.mjs';
export { countDecisions, plain as plainLog } from '../skills/update-decision-log/decision-log.mjs';

const FIELDS = `fragment F on SearchResultItemConnection{nodes{...on PullRequest{number title url body isDraft createdAt updatedAt additions deletions changedFiles reviewDecision
 repository{nameWithOwner} author{login} baseRefName headRefName
 reviewRequests(first:10){nodes{requestedReviewer{__typename ...on User{login} ...on Team{name}}}}
 latestReviews(first:10){nodes{state submittedAt author{login}}}
 reviewThreads(first:100){nodes{isResolved}}
 commits(last:1){nodes{commit{statusCheckRollup{state}}}}}}}`;
const QUERY = `query($a:String!,$b:String!,$c:String!){mine:search(query:$a,type:ISSUE,first:50){...F} toReview:search(query:$b,type:ISSUE,first:50){...F} reviewed:search(query:$c,type:ISSUE,first:50){...F}} ${FIELDS}`;

export function gh(args) {
  return new Promise((resolve, reject) =>
    execFile('gh', args, { maxBuffer: 64 << 20 }, (err, out, stderr) =>
      err ? reject(new Error((stderr || err.message).trim().split('\n')[0])) : resolve(out),
    ),
  );
}

export async function whoami() {
  return (await gh(['api', 'user', '--jq', '.login'])).trim();
}

export async function orgMembers(org) {
  const out = await gh(['api', `orgs/${org}/members`, '--paginate', '--jq', '.[].login']);
  return out.split('\n').filter(Boolean).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}

function shape(p, login) {
  const mine = p.latestReviews.nodes.find((r) => r.author?.login === login);
  return {
    repo: p.repository.nameWithOwner,
    repoShort: p.repository.nameWithOwner.split('/')[1],
    number: p.number,
    title: p.title,
    log: extract(p.body), // the decision log block from the description, or null
    url: p.url,
    author: p.author?.login || 'unknown',
    isDraft: p.isDraft,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    additions: p.additions,
    deletions: p.deletions,
    changedFiles: p.changedFiles,
    base: p.baseRefName,
    head: p.headRefName,
    reviewDecision: p.reviewDecision,
    requested: p.reviewRequests.nodes.map((r) => r.requestedReviewer?.login || r.requestedReviewer?.name).filter(Boolean),
    reviewers: [...new Set(p.latestReviews.nodes.map((r) => r.author?.login).filter((l) => l && l !== p.author?.login))],
    theirReview: mine ? { state: mine.state, at: mine.submittedAt } : null,
    unresolved: p.reviewThreads.nodes.filter((t) => !t.isResolved).length,
    ci: p.commits.nodes[0]?.commit.statusCheckRollup?.state || null,
  };
}

/** Open PRs written by `login`, PRs waiting on their review, and open PRs they reviewed before. */
export async function fetchPerson(login, org) {
  const scope = `is:pr is:open archived:false ${org ? `org:${org} ` : ''}sort:updated-desc`;
  const out = await gh([
    'api', 'graphql', '-f', `query=${QUERY}`,
    '-f', `a=${scope} author:${login}`,
    '-f', `b=${scope} review-requested:${login}`,
    '-f', `c=${scope} reviewed-by:${login} -author:${login}`,
  ]);
  const d = JSON.parse(out).data;
  const list = (k) => d[k].nodes.filter((n) => n && n.number).map((n) => shape(n, login));
  const toReview = list('toReview');
  const seen = new Set(toReview.map((p) => p.url));
  return { mine: list('mine'), toReview, reviewed: list('reviewed').filter((p) => !seen.has(p.url)), fetchedAt: Date.now() };
}

export function stageOf(p) {
  if (p.isDraft) return 'draft';
  if (p.unresolved > 0) return 'comments';
  if (p.reviewDecision === 'CHANGES_REQUESTED') return 'changes';
  if (p.reviewDecision === 'APPROVED') return 'approved';
  if (p.requested.length) return 'requested';
  return 'noreviewer';
}

const isBot = (l) => !l || /\[bot\]$|-bot$|^dependabot|^github-actions|^copilot/i.test(l);
const dirOf = (p) => p.split('/').slice(0, -1).join('/');

/**
 * Reviewer suggestions for a pull request, best first.
 * Proximity: who wrote or reviewed recently merged PRs in the repo that touch the same files (2 points
 * a file) or the same folders (1 point), capped so one heavy owner does not always win.
 * Load: review requests they have open across the org, plus the size of those PRs.
 * Score = capped proximity / (1 + load).
 */
export async function suggestReviewers(pr, me, org) {
  const [owner, name] = pr.repo.split('/');
  const q = `query($o:String!,$n:String!,$num:Int!){repository(owner:$o,name:$n){
    pullRequest(number:$num){files(first:100){nodes{path}}}
    pullRequests(states:MERGED,first:40,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{number author{login} files(first:60){nodes{path}} latestReviews(first:10){nodes{author{login}}}}}}}`;
  const repo = JSON.parse(await gh(['api', 'graphql', '-f', `query=${q}`, '-f', `o=${owner}`, '-f', `n=${name}`, '-F', `num=${pr.number}`])).data.repository;
  const files = new Set(repo.pullRequest.files.nodes.map((f) => f.path)), dirs = new Set([...files].map(dirOf));
  const people = new Map();
  const credit = (login, points, role) => {
    if (isBot(login) || login === me || login === pr.author) return;
    const x = people.get(login) || { login, proximity: 0, related: 0, active: 0, wrote: 0, reviewed: 0 };
    x.active++;
    if (points) { x.proximity += points; x.related++; x[role]++; }
    people.set(login, x);
  };
  for (const m of repo.pullRequests.nodes) {
    let points = 0;
    for (const f of m.files.nodes) points += files.has(f.path) ? 2 : dirs.has(dirOf(f.path)) ? 1 : 0;
    points = Math.min(points, 10); // one huge PR should not dominate
    credit(m.author?.login, points, 'wrote');
    for (const r of new Set(m.latestReviews.nodes.map((r) => r.author?.login))) if (r !== m.author?.login) credit(r, points, 'reviewed');
  }
  const CAP = 20;
  const top = [...people.values()].sort((a, b) => b.proximity - a.proximity || b.active - a.active).slice(0, 8);
  if (!top.length) return [];
  const lq = `query{${top.map((x, i) => `u${i}:search(query:"is:open is:pr archived:false ${org ? `org:${org} ` : ''}review-requested:${x.login}",type:ISSUE,first:30){issueCount nodes{...on PullRequest{additions deletions}}}`).join(' ')}}`;
  const load = JSON.parse(await gh(['api', 'graphql', '-f', `query=${lq}`])).data;
  top.forEach((x, i) => {
    x.waiting = load[`u${i}`].issueCount;
    x.waitingLines = load[`u${i}`].nodes.reduce((a, n) => a + (n.additions || 0) + (n.deletions || 0), 0);
    // People with no overlap still get a small base, so an idle teammate can outrank a swamped owner.
    x.score = (0.1 + Math.min(x.proximity, CAP) / CAP) / (1 + x.waiting + x.waitingLines / 500);
  });
  return top.sort((a, b) => b.score - a.score);
}

/** Mark a pull request ready (if it is a draft) and request a review. */
export async function markReady(pr, reviewer) {
  if (pr.isDraft) await gh(['pr', 'ready', pr.url]);
  await gh(['pr', 'edit', pr.url, '--add-reviewer', reviewer]);
}
