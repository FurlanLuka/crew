---
name: status
description: >
  What crew has right now — workstreams, running dev servers with their check verdict and URLs,
  recorded failures — in one readable summary. Use when the user asks what is running, what
  they have checked out, whether the servers are up, or "crew status".
user-invocable: true
---

Run `crew ls workstreams <project> --json` and `crew dev status $ARGUMENTS --json` — the
argument is a project or `<project>/<workstream>`; `ls workstreams` takes only the project half;
both bare when none. For every workstream marked `installing`, `crew setup status <ref>` — the
runners' table, which repo is at which step. For every workstream with `dev_running`, also `crew
dev check <ref>` (bare — one look; `--wait` only right after a start you made).
Summarize readably: runners still going first (per repo: step and how long), then
recorded issues (`checkout failed`, `install failed`, `server died`, `server not listening`,
`N issues` — with the `crew fix <ref> --print` / `crew verify <ref> <repo>` line), then
each workstream with its running servers, their check verdict and clickable URLs, then the
ones with nothing running. A folder workstream has no servers; name its folder. Open tasks are
`crew task ls <ref>` when the user asks about them. Refs as `<project>/<workstream>`. Do not guess; if a command fails, show the
error.
