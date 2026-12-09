---
name: update-decision-log
description: Write or update the standard pull request description (project context, goals of this PR, decision log) from this session's work and the PR's diff. Use when the user runs /update-decision-log, asks to update or write the decision log for a PR, or when another session asks this one to update its PR's decision log.
---

# Update the decision log

A pull request description is three parts and nothing else, in this order: the project context, the
goals of this PR, and the decision log. A human reviewer reads these instead of the diff. They sit
between two markers so tools can find them.

## Steps

1. **Find the pull request.** Use the argument if one was given (a number or URL). Otherwise use the PR for
   the current branch: `gh pr view --json number,url,headRefName,baseRefName`. If there is none, or this
   session worked on several PRs and it is unclear which one is meant, ask.
2. **Read what is there.** Get the diff with `gh pr diff <pr>`, and the existing block, if any:
   `node "<this skill's folder>/decision-log.mjs" read <pr-url>`
   Also check for a draft written before the PR existed (by the pre-pr-review skill):
   `node "<this skill's folder>/decision-log.mjs" draft` prints its path. If that file exists and the
   PR has no block yet, use the draft as it is: the user approved that text.
3. **Write the three parts** to a temporary file, in the format below. Sources, in order:
   - this conversation: what was decided, what the user asked for or rejected, what you chose on your own;
   - the existing block: keep its decisions unless the diff or this session shows they no longer hold;
   - the diff: every meaningful change must be covered by a decision or listed under "Not explained".
   Keep only decisions that show up in this PR's diff. If this session also worked on other PRs, leave
   their decisions out.
4. **Save it.** `node "<this skill's folder>/decision-log.mjs" write <pr-url> <file>`
   This replaces the whole description with the three parts. Anything else that was in it is removed
   (apart from hidden HTML comments, which other tools use as markers),
   so before you save, move what a reviewer still needs from the old description into a goal or a
   decision. Never edit the description by hand for this.
5. **Report** the PR link, how many decisions the log has, and anything under "Not explained".

## Format

```markdown
## Project context

<Two to four sentences: the project or epic this belongs to, what it is for, and where this PR sits
in it. Name the ticket. Take it from the ticket or epic, the project brief if there is one
(~/.review-home/projects/<epic>/BRIEF.md), or what the user said. Do not invent it: if you do not
know, ask.>

## Goals of this PR

- <An outcome this PR is meant to achieve, in terms a reviewer can check>
- ...

## Decision log

_Updated <YYYY-MM-DD>. Sessions: <session title> (<first 8 characters of the session id>)[, ...]._

<details>
<summary><b>1. The decision, as one plain sentence</b></summary>

- **Why:** <the reason, in one or two sentences>
- **Made by:** <"Human" | "Agent" | "Agent, confirmed by human">
- **Where:** <files or areas of the diff this explains>

</details>

<details>
<summary><b>2. ...</b></summary>
...
</details>

### Not explained

- <a change in the diff that no decision accounts for>
```

Write "- Nothing." under "Not explained" when every change is covered. The script adds the markers.
There is no "Considered" entry. If the existing log has them, leave them out; the script strips any
that remain.
Each decision is a disclosure, so a reader sees only the titles until they open one. The title has to
carry the decision on its own: write it as a full sentence, in plain words, with no markdown in it. Keep
the blank lines around the bullets, or they will not render as a list. "Not explained" is a normal
heading and stays open. If you write decisions as "### 1. ..." headings, the script folds them for you.
The goals are a bullet list and nothing else. Put nothing between the last goal and the decision log:
no "not in this PR" line, no checked or not-checked notes. The script removes anything left there. If
something was left out on purpose and a reviewer needs to know, that is a decision; log it.
Nothing else goes in the block. In particular, the results of the pre-PR adversarial review stay out
of the pull request.

## Rules

- A decision is a choice that could have gone another way and that a reviewer would want to know about:
  an approach, a trade-off, a limit accepted on purpose, something left out. "Added a test" is not one.
- "Made by" is about who made the call. "Human" means the user asked for it or chose it. "Agent" means you
  chose it and the user never weighed in; reviewers look hardest at these, so do not upgrade them.
- Do not guess a reason you do not have. Put the change under "Not explained".
- Aim for 3 to 10 decisions. Merge small related ones.
- Plain language. A reviewer who has not seen the code should follow it.
