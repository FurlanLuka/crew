# Moving to another machine

Export here, import there, one item at a time.

Older lines here say "project" for a repo, "workspace" for a project and "worktree" for a
workstream: the words before crew 8.0. The commands spelled that way still work; prefer the new
ones (`crew ls repos`, `crew add workstream`, `crew rm workstream`).

```
crew export [<file>|-] [--all | --projects=<a,b> [--workspaces=<x,y>]]     default file ./crew-export.json; - is stdout
crew import <file>|- [--plan | --all [--replace] [--pull] [--no-install] [--no-smoke] [--wait] | project <name> [--path=<dir>] [--replace] [--name=<new>] [--setup=<cmd>] [--env-cmd=<cmd>] | workspace <name> [--pull] [--no-install] [--no-smoke] [--wait]]
                                                         <project|workspace>\t<name>\t<status|outcome>\t<detail>
```

- A bundle carries projects by **git remote** (dev servers, bindings, setup, env command —
  no path) and each project's **workstreams** by name, with their repos and modes. Never checkouts, ports,
  overrides or folder workstreams. A project whose checkout has no remote still exports, as config only: `export`
  says so (`<name> has no git remote — it cannot be cloned on another machine`; `--json`
  lists them under `no_remote`).
- Without `--projects`, `export` takes everything; with it, every workspace named must be
  covered by them. `-` as the file writes the bundle to stdout (narration on stderr) — how
  the page downloads it; `crew import -` reads one from stdin.
- Bare `import` is the plan (`--plan`); crew's page walks the same plan item by item.
- **You drive it with modes.** `--plan` first: one row per item —
  `project\t<name>\texists|other remote|clone|found|blocked|missing\t<detail>` (`exists` = here under the
  same remote, nothing to do; `other remote` = the name is here but its checkout points elsewhere, detail
  names it; `clone` = not here, detail is where the clone lands; `found` = not here, but a checkout of that
  remote is already in your code folders, detail is its path — `--path=<detail>` uses it, a bare
  `project <name>` or `--all` still clones; `blocked` = that dir is already taken — `--path` adopts it, or
  delete it; `missing` = no remote in the bundle — `--path=<dir>` is the only way, an old bundle's path is
  shown as the hint) and `workspace\t<name>\texists|ready|needs\t<members>`. Then per item:
  `crew import <file> project <name> [--path=<dir>] [--replace] [--name=<new>] [--setup=<cmd>] [--env-cmd=<cmd>]`
  prints the same row with the outcome — `imported`, `imported (cloned)`, `replaced`, `replaced (cloned)` —
  and the path; `--name=<new>` onto a name already in the pool is refused before any clone, and a rename
  prints `! <who>'s <VAR> point at <old> — left alone until re-bound` for the bundle's bindings it leaves
  behind; a name already in the pool needs `--replace`: same remote swaps the config and keeps the checkout,
  another remote clones fresh (refused while a workspace still has the project — its worktrees hang off the
  old checkout). A repo you already have on disk is cloned a second time unless you `--path` it — that is
  the trade, not a bug. `crew import <file> workspace <name> [--pull] [--no-install] [--no-smoke] [--wait]`
  creates it once every member is in the pool — **exactly the way `crew add worktree` makes one**: the base
  table (`--pull` fast-forwards the local bases first; say so when it prints `behind`), then one runner per
  project in the background; the row says `created\tinstalling — crew setup status <name>/main` and you poll
  that. With `--wait` the row carries the verdict: `created … N issue(s) recorded — crew fix
  <name>/main --print`, exit 1. `crew import <file> --all [--replace] [--pull] …` does the
  whole bundle: every project not here is cloned, the ones here kept unless `--replace`;
  any `blocked` or `missing` row — and, under `--replace`, an `other remote` row for a
  project a workspace still has — refuses the run up front, before a single clone; a
  project that fails on the way is a `failed` row and exit 1; a workspace already here is
  a `kept local` row. Output rows
  `<kind>\t<name>\t<outcome>\t<detail>`. A replace on a project here whose bundle entry
  has no remote (a config-only export) swaps the config and keeps the checkout.

## The whole move

**Not in the bundle, so carry it by hand first:** unpushed work (push the branches), `.env` files (the user copies
them into the clones there, before the workstreams are made), overrides (`crew ls overrides <ref>` names
them; the user sets them again there, never print the values).

`crew import … workspace <project>` makes every workstream the bundle has for that project. Its row names only
`<project>/main`; follow each one from `crew ls workstreams <project>`.

**"Set crew up on my other machine"**
1. Here: `crew export ~/Desktop/crew.json --all` (or Export on crew's page).
2. There: `crew import ~/Desktop/crew.json --plan` — read every row. Then per project:
   `clone` → `crew import … project <name>` (it clones into `~/.crew/projects/<name>`; if
   the user already has that repo checked out, `--path=<dir>` adopts it instead);
   `blocked` → `--path=<dir>` for the dir that is there, or have the user delete it;
   `missing` → ask where the repo is, then `--path=`; `exists` → leave it, or `--replace`
   if the user wants the bundle's servers and bindings; `other remote` → ask which repo is
   right — `--replace` clones the bundle's.
   Then `crew import … workspace <name> --pull` for each `ready` one — it makes the project's
   workstreams the way `add workstream` does (base table, then the runners in the background)
   and returns; poll `crew setup status <name>/<workstream>` for each and act on the first `✗` while the
   rest install; relay the final table and any `crew fix … --print` line. `--all --pull` is
   the one-shot when every row is `clone`/`exists`/`ready`; add `--wait` to have it block.
