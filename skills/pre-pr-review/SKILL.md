---
name: pre-pr-review
description: The step between finished work and a pull request. Drafts the PR description (project context, goals, decision log), has an independent reviewer attack the diff and the decision log, then puts the review results and the log in front of the user for approval. Use when the user runs /pre-pr-review, asks for an adversarial review, says the work is ready to become a PR, or when opening a PR was blocked for lack of approval.
---

# Pre-PR review

Work becomes a pull request only after two things: an independent reviewer has tried to break both the
code and the reasoning behind it, and the user has read the review results and the decision log and
approved them. The review results are for the user. They do not go into the pull request.

## Steps

1. **Collect the change.** Find the base branch (ask if it is not obvious; do not assume `main`), and
   get the diff with `git diff <base>...HEAD` plus any uncommitted work.
2. **Draft the PR description** in the format the update-decision-log skill defines: project context,
   goals of this PR, decision log. There is no pull request yet, so save it to the draft file whose path
   this prints: `node "<update-decision-log skill folder>/decision-log.mjs" draft`
   If a draft is already there, update it.
3. **Hand the diff and the draft to an independent reviewer.** Start a fresh subagent (not a fork: it
   must not see this conversation). Give it the diff, the draft, and the brief below, and nothing about
   what you think of the work.
4. **Settle each finding.** Fix the code, or correct the log, or note why the finding does not hold.
   - If a finding questions a decision marked "Made by: Agent", do not settle it yourself. Keep it for
     the user in step 6.
   - Never make a finding go away by rewording the log to match the code. If the code does something
     the log did not say, either the log was missing a real decision (add it, marked "Agent") or the
     code is wrong.
5. **Go again** with a new fresh reviewer if anything changed. Stop when a round comes back with nothing
   that needs a change, or after three rounds.
6. **Put it in front of the user.** Show, in this order:
   - the review results: how many rounds, each finding and what happened to it (fixed, log corrected,
     not acted on and why), and anything still disputed;
   - every decision made by the agent alone that the reviewer questioned, as a choice for them to make;
   - the full draft: project context, goals, and decision log.
   Then ask them to approve it, or say what to change. Do not summarize the log in place of showing it.
7. **On their answer.**
   - Changes asked for: make them, and if the code or a decision changed, go back to step 3.
   - Approved: record it with `node "<update-decision-log skill folder>/decision-log.mjs" approve`.
     Run this only after the user has said yes to the text and the code as they are now. Never run it
     on your own judgment, and never to get past a blocked `gh pr create`.
8. **After approval,** commit if the user wants, and open the pull request only if they asked for one.
   Approval covers the files and the draft as they were when it was recorded: it survives committing
   that same work, but any further change needs a new approval. Once the PR exists, the
   update-decision-log skill moves the draft into its description.

## Brief for the reviewer

> You are reviewing a change before it becomes a pull request. You have the diff and the author's
> draft description: project context, goals, and decision log. Assume the author is wrong until the
> diff shows otherwise. Report only what you can point to in the diff or the draft. For each finding
> give: what, where, why it matters, and what would settle it.
>
> Check, in this order:
> 1. **Goals against diff.** Does the diff achieve each stated goal? Does it do things outside them?
> 2. **Log against diff.** For every decision: does the diff actually do what the entry says? Is the
>    stated reason true of this code?
> 3. **Undeclared changes.** Anything in the diff that no decision accounts for and that is not listed
>    under "Not explained".
> 4. **The reasoning itself.** Decisions whose reason is weak, where a clearly better approach exists,
>    or that accept a limit a reviewer would not accept. Look hardest at "Made by: Agent".
> 5. **The code.** Bugs, broken edge cases, missing tests for the behavior the log claims.
>
> End with one line: "Needs changes" or "Nothing that needs a change".
