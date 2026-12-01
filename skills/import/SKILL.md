---
name: import
description: >
  Guided import of a crew export onto this machine — asks where the bundle file is, walks the
  plan and decides each repo (clone, adopt a checkout already here, replace) and project with
  its workstreams with the user.
  Use when the user mentions a crew export/bundle/JSON from another machine, wants to move or
  copy their crew setup here, or says "import my workstreams" / "set crew up on this Mac".
user-invocable: true
---

Bring a crew export ($ARGUMENTS is the file, if given) onto this machine, one decision at a
time. A repo is its git remote: the default is a clone into `~/.crew/projects/<name>`;
never adopt a path without asking.

1. No file given: ask where it is (`~/Desktop/crew.json`? a path they pasted?). Confirm it
   reads: `crew import <file> --plan --json` (bare `crew import <file>` is the plan too; `-`
   reads the bundle from stdin). An 8.0 export carries each project's workstreams with their
   repos; a 7.x export (bundle version 2) still imports.
2. Show the plan as a short table: repo / status / detail. Explain the statuses in one
   line each: `exists` (here under the same remote — nothing to do), `other remote` (the
   name is here but points at another repo), `clone` (not here; would clone into the dir
   shown), `blocked` (that dir is already taken), `missing` (no remote in the bundle — a
   path is the only way; an old bundle's path is shown as the hint).
3. For each repo, ask one question with the real options: for `clone` — clone there,
   or point at a checkout they already have (ask the path — a repo already on disk would
   otherwise be cloned twice); for `blocked` — adopt the dir that is there, or delete it
   first; for `missing` — the path of the checkout; for `exists` — keep local or
   `--replace` with the bundle's servers and bindings (checkout kept); for `other remote`
   — which repo is right (`--replace` clones the bundle's; refused while a workstream here still
   holds the repo). Run `crew import <file> project <name> [--path=…] [--replace]` per
   answer and show the row it prints. To import under another name, `--name=<new>` — a
   name already in the pool is refused before anything is cloned, and the `!` line names
   the bundle's bindings left pointing at the old name; relay it.
4. Projects: for each `ready` one, `crew import <file> workspace <name> --pull` — this
   makes its workstreams the way `crew add workstream` does: fetches and fast-forwards
   the local bases, then one runner per repo in the background (checkout, install,
   smoke) and returns. Relay the base table, then poll `crew setup status <name>/<workstream>`
   (exit 2 while running); a `✗` row is on the workstream the moment it fails — `crew fix
   <name>/<workstream> --print` has the evidence — act on it while the rest install. Relay the
   final table. A `needs …` one: name what is missing and skip.
5. Finish with `crew ls workstreams` and the next step: `crew add workstream
   <project>/<name> --like=<ref>` for another line of work, or `crew dev start <ref>`.

Paths the user types may contain `~`; pass them through as given. Never print binding
values. If a command fails, show the error and the option that remains.
