# The review flow

How a piece of work gets from a Claude Code session to a merged pull request, and what each person
reads along the way. The idea behind it: agents read the code, people read the decisions.

## Set up once

```sh
npm run setup      # links the two skills and registers the hook for every Claude Code session on this machine
npm start          # the home page; run it inside tmux to keep it beside your sessions
```

`npm run setup -- --status` shows what is installed. `npm run setup -- --remove` undoes it.

## The steps

| # | Step | Who | Where | What comes out |
| --- | --- | --- | --- | --- |
| 1 | Work | You and a Claude session | Any repo. Start one with `n` on the home page | Code on a branch. The session shows under "In progress, no PR yet" as `working` |
| 2 | Pre-PR review | The session, plus a fresh reviewer agent | `/pre-pr-review` in the session | A draft description and the review findings. The session shows as `log drafted` |
| 3 | Approval | You | In the session | You read the findings and the decision log, and approve or send it back. The session shows as `approved` |
| 4 | Open the PR | The session | `gh pr create` | A pull request whose description is the approved draft |
| 5 | Ready for review | You | `m` on the PR in the home page | The PR is marked ready and a reviewer is requested |
| 6 | Review | The reviewer | Their home page: `l` for the description, `d` for the diff | Comments, approval, or changes requested |
| 7 | Respond | You and the session | Enter on the PR resumes its session | Fixes pushed, and the decision log updated if decisions changed |

### 1. Work

Sessions do not need a pull request. Plan and build in the same session; there is no separate
planning step.

### 2. Pre-PR review

`/pre-pr-review` drafts the description (below), then starts a reviewer agent that has not seen the
conversation. It gets only the diff and the draft, and checks in this order: do the changes meet the
stated goals, does the code do what each decision says, is anything in the diff unaccounted for, is
the reasoning sound, and are there bugs. The session fixes what it can and runs a new reviewer, up
to three rounds.

Two rules hold throughout:

- The session cannot settle a challenge to a decision the agent made on its own. That goes to you.
- A finding is never closed by rewording the log to match the code.

### 3. Approval

The session shows you the findings and what happened to each, the agent-made decisions that were
challenged, and the full draft. Nothing becomes a pull request until you say yes. Approval covers the
files and the draft as they are at that moment: committing that work keeps it, any further change
ends it.

The review findings are for you. They are not written to the pull request.

### 4. Open the PR

With the hook installed, a Claude session cannot run `gh pr create` without a current approval; it is
told why and sent back to step 2. Once the PR exists, the session writes the approved draft into the
description.

### 5. Ready for review

`m` shows a short checklist (draft state, decision log, CI) and a ranked list of reviewers: people
who wrote or reviewed recent work on the same files, moved down by how many reviews they already have
waiting and how large those are. You pick one and confirm.

### 6. Review

The reviewer reads the description first. The diff is there to check a decision against, not to be
read end to end.

### 7. Respond

After a push, the session is told to update the decision log if any decision changed
(`/update-decision-log`). Pushing does not need a new approval; only opening a PR does.

## The pull request description

Three parts, always in this order, and nothing else. Writing them replaces the whole description; two
hidden markers around them let tools find them:

1. **Project context.** Two to four sentences on the project this belongs to and where the PR sits in it.
2. **Goals of this PR.** A short list of what it is meant to achieve, in terms a reviewer can check.
3. **Decision log.** Each decision is a disclosure showing only its title until opened, with why, who made the call (human, agent, or agent confirmed by human), and where it shows in the diff. It ends with "Not explained": changes no decision accounts for.

## Projects

A project is a Jira epic and its pull requests, or, without a Jira cache, a repository and its pull requests. You can also create one before any work exists: `P` lists the Jira tickets assigned to you, and the one you pick becomes a project that collects pull requests and sessions carrying its key (or the key of a ticket under it). Enter on a project heading opens its orchestrator
session, which can:

- read the transcripts of the project's sessions;
- ask a copy of a session a question without disturbing the original;
- message a running session, without asking you first only when that session is in auto mode;
- keep the project decision log (decisions that span pull requests) and publish it as an artifact page.

`a` on a pull request or a project lists the artifacts and documents its sessions produced.

## What enforces what

| Rule | Enforced by | Can be bypassed by |
| --- | --- | --- |
| No PR without your approval of the pre-PR review | The hook, on `gh pr create` from a Claude session | Opening the PR by hand in a terminal or on GitHub |
| Approval only after you say yes | The skill's instructions | A session that ignores them; nothing technical stops it |
| Review findings stay out of the PR | The script that writes the description | Editing the description by hand |
| Description has all three parts | The same script | Editing the description by hand |
| Decision log updated after a push | A reminder to the session | The session judging nothing changed |

Everything else is shown, not enforced: the home page flags a PR with no decision log, but lets you
mark it ready.

## For teammates without this tool

`node repo-kit/install.mjs <path-to-repo>` copies the two skills and the hook into a repository's
`.claude/` folder. Once that is merged, every Claude Code session in that repository follows steps 2
to 4 and 7, with or without the home page.
