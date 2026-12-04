# review-home

A terminal home page for pull requests: where your own PRs stand, which reviews you owe, and the Claude Code sessions behind each PR.

The review flow this tool supports, from a working session to a merged pull request, is described step by step in [FLOW.md](FLOW.md).

## Install and run

Needs Node 20 or later, the [GitHub CLI](https://cli.github.com) signed in (`gh auth login`) and, for
sessions, the [Claude Code](https://docs.claude.com/en/docs/claude-code) CLI. tmux is optional but
recommended. There are no npm dependencies, so there is nothing to install beyond cloning.

```sh
git clone https://github.com/sosalover/review-home.git
cd review-home
npm start          # interactive; run it inside tmux to keep the home page beside the sessions
npm run dump       # print one frame and exit (add: -- --people <login> --tab 2)
npm test           # unit tests
```

It works with no configuration: it lists your open pull requests across every repository you can
reach, grouped by repository. To narrow it to one organization or point it at your clones, see
[Config](#config). Runs on macOS and Linux; on Windows use WSL.

## Set up the flow

```sh
npm run setup               # link the skills and register the hook for all your Claude Code sessions
npm run setup -- --status   # what is installed
npm run setup -- --remove   # undo
```

This links `/pre-pr-review` and `/update-decision-log` into `~/.claude/skills` and adds a hook to `~/.claude/settings.json` (the previous file is saved beside it). After that, a Claude Code session in any repository cannot open a pull request until you have approved its pre-PR review. The home page says so in its top line when this has not been run.

## Keys

| Key | Action |
| --- | --- |
| Up / Down, `j` / `k` | Move between pull requests |
| Left / Right, `1`-`9` | Switch developer tab |
| `p` | Pick anyone in the GitHub org and open their page (fetched on demand) |
| `w` | Close a developer tab |
| Enter | Resume the Claude Code session linked to the PR |
| s | Same, but stacked under the session already showing (tmux only) |
| d | Page through the PR's diff |
| m | Mark your PR ready for review and pick a reviewer from a ranked list (asks before it does anything) |
| `n` | Start a session in any cloned repo; the selected PR's repo is offered first, and the session opens already told which PR it is for. From a project you created, the session is attached to it |
| `P` | Create a project from a Jira ticket assigned to you |
| `D` on a project you created | Remove it (its folder and logs are kept) |
| `x` | Shut down the session for the selected row, after a confirmation: closes the pane it was opened in from here. For a session without a PR that runs in another terminal, stops that process. Nothing leaves the list and it can be resumed |
| `X` on a session without a PR | End it: shut it down and drop it from the list in one step, after a confirmation. The transcript stays on disk, and `H` then `h` brings it back |
| `h` on a session without a PR | Hide it from the list without shutting it down; `h` again on a hidden one brings it back |
| `H` | Show or hide hidden sessions |
| a | List artifact and document links from the PR's sessions (or the whole project's); Enter opens one |
| l | Show the decision log for the PR, or for the project when its heading is selected |
| Enter on a project heading | Open the project's orchestrator session |
| Ctrl+] | Jump between the home pane and the session pane (tmux only) |
| `o` | Open the PR in the browser |
| `r` | Refresh (also runs every `refreshMinutes`) |
| `q` | Quit |

Inside tmux, the home page shrinks to a sidebar and the session (or diff) opens in a pane to its right. Opening another one swaps it in; the previous one keeps running in a background window and comes back when you open it again. `s` stacks instead of swapping. Move between panes with `Ctrl+b` then an arrow key. Outside tmux, the session takes over the terminal and the home page returns when you exit it.

## How things are linked

- **Stages** come from GitHub: draft, open comments (unresolved review threads), changes requested, approved, reviewer requested, or no reviewer.
- **Sessions** come from the transcripts in `~/.claude/projects`. A session is linked to a PR when its transcript mentions the PR's URL, or when it ran in a clone of the repo on the PR's branch. Scan results are cached in `~/.cache/review-home/sessions-v3.json`.
- **Groups** are repositories by default. With a Jira cache ([Config](#jira-optional)) they are Jira epics instead.

## Config

Optional. Copy `config.example.json` to `config.json` (it is git-ignored) and change what you need:

| Key | Default | What it does |
| --- | --- | --- |
| `org` | none | GitHub organization to limit PR searches to. Also needed for `p` (the people list). |
| `cloneRoots` | `~/code`, `~/src`, `~/projects`, `~/Documents/GitHub` | Folders holding your local clones, one level deep. Used to link sessions to PRs and for `n`. |
| `refreshMinutes` | `5` | How often the page refreshes itself. |
| `floatingDays` | `14` | How far back "In progress, no PR yet" looks. |

### Jira (optional)

`P` needs no setup beyond the Atlassian connector being connected in Claude: the app has no Jira credentials, so it asks a headless `claude -p` run to list your open tickets (about ten seconds, and it uses a little of your Claude usage). Set `jira.cloudId` in `config.json` to skip the site lookup. A project made this way collects PRs and PR-less sessions whose branch or title carries its key, or the key of a ticket whose parent it is.


To group pull requests by Jira epic, put a cache of your tickets in `data/jira-cache.json` (git-ignored),
in the shape of `data/jira-cache.example.json`. PRs are matched on the Jira key in their title or branch
name. The app never calls Jira itself, so refresh the file however suits you (by hand, a script, or by
asking a Claude session with Jira access). Tickets missing from the cache are grouped by project and
flagged.

## Sessions without a PR

Your own page has an "In progress, no PR yet" section: sessions from the last 14 days (`floatingDays` in `config.json`) that are not linked to any open PR. Each shows whether `/pre-pr-review` has drafted the description and whether you approved it. Enter resumes one.

## Projects and the orchestrator

Each group heading on your own page (an epic, or a repository without Jira) is a project. Enter on it opens an orchestrator Claude Code session in `~/.review-home/projects/<epic>/`. The home page writes two files there each time:

- `BRIEF.md`: the project's pull requests, tickets, and linked sessions (id, directory, transcript, whether it is running, permission mode).
- `CLAUDE.md`: the orchestrator's instructions. It can read session transcripts, ask a forked copy of a session a question (`claude -p --resume <id> --fork-session`), and message running sessions. It messages a session without asking only when that session is in `auto` permission mode.

## Decision logs

A pull request's project context, goals and decision log live in its description, between `<!-- decision-log:start v1 -->` and `<!-- decision-log:end -->`. The `/update-decision-log` skill in `skills/update-decision-log/` writes it from the session that did the work. `npm run setup` installs it for all your sessions.

The home page reads the log from the description, marks PRs that have one with `log`, and shows it with `l`. That works on other developers' pages too. The project log has no pull request, so the orchestrator keeps it in `decisions/PROJECT.md` in the project folder.

## Adding the decision log to a repository

```sh
node repo-kit/install.mjs path/to/<repo>
```

This copies the `update-decision-log` and `pre-pr-review` skills and a small hook into the repo's `.claude/` folder and registers the hook in `.claude/settings.json`. Nothing is committed. Once those files are merged, a Claude Code session in that repo cannot run `gh pr create` until the user has approved the pre-PR review results and the decision log (`/pre-pr-review`), and approval lapses if the files change afterwards. After a PR is opened or marked ready the session is told to write the description (project context, goals, decision log), and to consider updating it after a push. The review results themselves stay out of the PR.
