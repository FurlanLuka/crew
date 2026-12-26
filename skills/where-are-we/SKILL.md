---
name: where-are-we
description: >
  Where this session's work stands: what is done, what is left, what needs the user, and how far it got
  (committed, pushed, merged, released, installed). Use on "where are we", "status", "is it done?", "what's
  left", "did you merge it?", "is it deployed?" or a return after a break. For what crew is running
  across workstreams (servers, checkouts, every task), use the status skill.
user-invocable: true
---

The user has been elsewhere and wants one look, not a history. $ARGUMENTS may name one piece of the work: answer
for that alone.

## Check, then answer

Take what was asked and decided from the conversation. Take how far it got from the source, now; what you
said earlier may have changed since. Run only what applies, together:

- **Committed, pushed**: `git status --short --branch` and `git log --oneline @{upstream}..` in each repo touched
  (no upstream: nothing is pushed). `git fetch` first when merged or behind matters.
- **PR**: `gh pr view --json state,mergeable,reviewDecision,statusCheckRollup,url`.
- **Released, installed**: the newest tag that holds the commit (`git tag --contains`; after a
  squash merge that is the PR's own commit, `gh pr view --json mergeCommit`), then the version that is running. A release is not an install, and an install is not a restart.
- **Running now**: background commands and agents you started, and tasks you opened: `crew task ls <ref>` for
  each workstream you opened one in. None opened, or no crew here: skip it.

Look only: nothing is started, fixed, pushed or cleaned up on the way. Something you could not check is
"not checked", never a guess.

## The answer

First one sentence with the verdict: done, still working, or waiting for the user, and on what. When that says it
all ("Yes, merged and installed"), stop there. Otherwise only the parts that have something in them:

1. **Needs you**: each decision, approval or try-out only they can do, one line each. Questions they never
   answered count.
2. **Done**: by what it does for them, with how far each got when that differs. "Fixed, not pushed" is not done if
   they asked for it live.
3. **Left**: what they asked for that is not finished, including what failed or was skipped, and what you are on now.

Aim for under ten lines. Leave out hashes, file names, test counts and anything offered but never asked for.
Give a time only for a thing you can time. End with the one next step, as a question if it needs a yes.
