---
name: voiceos-evals
description: Running Voice OS's one prompt eval left, the narrator's (src/announce), which words the Voice OS tab's news — the exact commands, what it costs, and the spending rules. Use before running, adding to or reading any eval in voiceos/evals, or when a change to the announce module needs measuring.
---

# Voice OS evals

The kernel, judge, route and voice-lines suites went with voice. What is left is the narrator's
suite, run against the announce module (`src/announce/`): the narrator words each finished turn a
session sends as news for the Voice OS tab, with Claude Haiku. Its prompt and model changed in the
8.0 review round (Haiku instead of Sonnet, no "More on screen." or "Say options to hear them."
tails), so the baseline predates them: re-run the suite and update the baseline when the developer
asks, never before. It runs the real prompt against the real model, so **every run bills the
developer's Anthropic key.** Unit specs (`bun test src evals`, typecheck, lint) are free — lean on them first.

## Spending rules (the developer's)

- Say the cost before any paid run, and name the cases. A "yes" covers that one run; ask again before
  the next full one.
- Iterate with `--only=<id,id>` on the cases a change touches. Never start a full run on your own,
  not even at the end of a feature.
- Nothing paid ever runs in GitHub CI: no evals, no live tests, no API keys in workflows.

## Commands

All from `voiceos/`, `export PATH=$HOME/.bun/bin:$PATH` first.

| Command | What | Cost |
|---|---|---|
| `bun evals/run.ts narrator --only=<id>,<id>` | just those cases: no scores, no baseline | a few cents |
| `bun evals/run.ts all` | the whole narrator suite (the narrator's model, three runs a case, each judged by Sonnet); fails below the floors or the baseline | ~$1 |
| `bun evals/run.ts all --update-baseline` | after an intended change, full run only | ~$1 |

`--narrator-model=` tries another model without touching the baseline. Results land in
`evals/results/`.

## Adding cases

Cases live in `evals/narrator/cases.json` and use crew's generic example names (store-front,
store-api, checkout-api, signals, admin, infra-ops), patterned on real sessions and never copied
from them. After editing it: `bunx biome format --write evals/narrator/cases.json` and
`bun test evals` (free) before any paid run.
