# Workstreams: create, set up, verify, fix, remove

The runners that build a workstream, what they record, and the removals.

Older lines here say "project" for a repo, "workspace" for a project and "worktree" for a
workstream: the words before crew 8.0. The commands spelled that way still work; prefer the new
ones (`crew ls repos`, `crew add workstream`, `crew rm workstream`).

```
crew add workstream <project>/<name> [<repo>…] [--direct] [--like=<ref>] [--dir=<folder>] [--name=<title>] [--pull] [--no-install] [--no-smoke] [--wait]
crew add repo <project>/<workstream> <repo>… [--direct] [--wait]   repos into one workstream (no slash: crew add project)
crew rm workstream <project>/<name> [--dry-run]                    the last one takes the project with it
crew rm repo <project>/<workstream> <repo> [--dry-run]             a repo out of one workstream (no slash: crew rm project)
crew rename workstream <project>/<workstream> <new-name>          Renamed <project>/<workstream> → <project>/<new-name>   --json: {from, to, warnings: []}
crew backup                                                        backup\t<id>\t<n files>\t<size>   --json: {id, version, at, files, bytes}
crew restore [<backup>] [--version=<v>] [--dry-run] [--yes] [--wait]   Restore <id> (crew <version>, taken <at>) and the plan; with --wait, Restored. and each remote's line
                                                                   back to a backup: records, binaries (downloaded when none kept), remotes; checkouts made since trashed
crew add workspace <name> [<project> ...] [--direct] [--wait]     <project>\t<added|failed>\t<worktree|direct>\t<detail>
crew rm workspace <workspace> <project> [--dry-run]                remove a project from a workspace
                                                                   --dry-run: <ref>\t<project>\t<path>\t<n> uncommitted\t<n> commits not on the base\t<size>
crew rm <project> [--dry-run]                                    Removed project: <project>   the whole project, every workstream; --dry-run lists what it takes
crew add worktree <workspace>/<name> [--pull] [--no-install] [--no-smoke] [--wait]
crew duplicate <project>[/<workstream>] <new-workstream> [--no-install] [--no-smoke] [--wait]
crew rename worktree <workspace>/<worktree> <new-name>            Renamed <workspace>/<worktree> → <workspace>/<new-name>   --json: {from, to, warnings: []}
crew setup <project>[/<workstream>] [<repo>...] [--no-smoke] [--wait]
crew setup status <project>[/<workstream>] [--wait]               ✓|✗|▸ <project>  <step> <took> · <step> <took> · ▸ <running step> | <step> — <reason>
crew setup logs <project>[/<workstream>] <repo>[/<server>] [--lines=<n>]
crew verify <project>[/<workstream>] [<repo>...] [--wait]
crew fix <project>[/<workstream>] [--print]
crew rm worktree <workspace>/<name> [--dry-run]
crew ls bases <project>
crew migrate [--dry-run] [--yes]
```

- **A new workstream names its repos, copies another's (`--like=<ref>`, overrides too), or
  is a folder (`--dir`).** `--direct` holds the named repos' canonical checkouts — not
  isolated, one workstream at a time per repo. `--name` is a title for the page.
- **A worktree is made in the background, one runner per project.** `add workstream`, `add repo`,
  `add worktree`, `duplicate`, `setup`, `verify`, `add workspace <ws> <p>…` and `import … workspace` record
  what they are about to make, reserve the worktree's ports, start one runner per project (a window of tmux
  session `crew-setup-<ws>--<wt>`: checkout → `.env` → `mise trust` → install → a smoke of that project's
  own servers → record) and **return at once**. Wall clock is the slowest project, not the sum. Nothing is
  finished when the command returns — `crew setup status <ref>` is where the verdicts are.
- **Poll `crew setup status <ref>`** (or `--json`): one row per project with its state
  (`starting`, `running`, `ok`, `failed`, `interrupted`), its steps in order with how long
  each took, the running one marked `▸`, a failed one with its reason. Exit **2 while any
  runner is alive**, **1** once all stopped with anything recorded, **0** otherwise. A
  failure is recorded on the worktree **the moment it happens** — `crew fix <ref> --print`
  has it while the other runners still install, so act on the first failure early instead
  of waiting for the slowest install. `--wait` stays until no runner is left (then 1 or 0).
  `crew setup logs <ref> <project>` is what an install is printing right now (its steps
  and the package manager's output) — read it when a step is taking long.
  `crew setup logs <ref> <project>/<server>` is what that server printed while setup or
  verify tried it — the evidence when a server died during verify and nothing runs now.
- `--wait` on any of the creating commands does the polling for you: the table live in a
  terminal, then the summary — issues and the fix line — and exit 1 while anything is
  recorded. `--json` without `--wait` is `{ref, running: true, projects}` (no health yet);
  `--wait --json` is `{ref, projects, health}` as before. Without a terminal and without
  `--wait`, the command prints the `crew setup status` line and exits 0.
- `add workspace` takes any number of projects in one call — `store-api store-app
  checkout-api` — and creates the workspace if it is new (and takes it back when a name
  fails the pre-flight). Names are
  checked before anything happens; then the members are recorded and their runners start
  in every worktree of the workspace. `added` means **recorded and installing**, not done —
  the `crew setup status <ws>/<wt>` line is printed per worktree; with `--wait` the rows say
  `added` or `failed` for real and exit 1 on any failure. A checkout or install that fails
  keeps the member, recorded on that worktree. One call, not one per project.
- `--direct` adds the projects by their canonical paths instead of git worktrees — for a repo
  that must not be checked out twice.
- `rename worktree` is synchronous: the directory, every checkout's `crew/<ws>/<wt>/<p>`
  branch, the setup table, runner logs and dev logs move to the new name; overrides,
  reserved ports and a recorded failure travel with the record; the prompt is regenerated.
  Refused while its dev servers or a setup runner are alive, on a pre-2.0 workspace, on a
  check target, and when the new name or a branch it would take exists. A checkout on its
  own branch is kept and named in a `!` line. Interrupted, run it again with the same new
  name to finish. Shells, editors and agents opened on the old paths keep them — `crew
  claude` / `crew edit` the new ref. A pushed branch keeps its old upstream name; proxy
  hostnames change with the slug.
- `add worktree` prints each project's base branch and how far behind origin it is; `--pull`
  fast-forwards the local bases first (never touches a checked-out feature branch) — that
  part is in the foreground, before the runners start. Each runner: the checkout (with the
  repo's git hooks off — a hook written for a user's checkout does not get to fail crew's;
  `mise trust` when there is a `mise.toml`), `.env` copied from the canonical repo or a
  sibling worktree (`.env*` and the `.local.env` / `.local-overrides.env` files a get-env
  script merges), the install, the env command when the project has one, then the smoke
  of that project's servers — each watched
  until it listens on its port, dies, or a minute passes. **Each server is smoked on its
  own**: siblings' URLs are resolved (ports were reserved first) but nothing answers on
  them; a server that exits at boot because its upstream is unreachable reads `died` with
  the connection error in its evidence — that is the evidence to read, not a crew fault. A
  failed install keeps the worktree and ends that runner (no smoke of a half-installed
  checkout); `crew setup <ref> <project>` re-runs it.
- **Creation never stops.** Every runner runs to its own end; a failure at any stage is an
  issue **recorded on the worktree** (`checkout failed: x`, `install failed: x`, `server died:
  x/y`, or `N issues` in `crew ls worktrees`, `installing` in the dev column while runners
  are alive). A runner that vanished without a verdict (a killed window, a reboot) is
  recorded as `interrupted` by whoever looks next — never a clean row. Creation never opens
  a TUI: it prints the runners' table as it stands, the `crew setup status` line, and crew's
  page when the server runs — the page follows the runners live.
- **Verify** finishes what is missing — checks out and installs a project that has no
  checkout, re-installs one whose install failed — and smokes every project, one runner per
  project; each clears or rewrites its own project's record. **Name the project you fixed**
  (`crew verify <ref> <project>`) and only its runner starts — the others keep their record
  and their result. `crew fix <ref>` opens Claude with every issue, its evidence and the env
  anomalies — the user runs it. **You are already here: `crew fix <ref> --print`** prints
  that same prompt (the 30-line install tails, the dead servers' log lines, the anomalies)
  so you fix the cause yourself, then `crew verify <ref> <project> --wait`. Without a
  terminal bare `fix` prints too, so you cannot get it wrong. `--json` is the recorded
  health as data; `ls worktrees --json` carries the same `issues[]`. A plain `dev start`
  never clears health; the CLI prints the issues and proceeds (`! <ref>: … — crew fix … /
  crew verify …`). `verify` and `setup` refuse while the worktree's servers are running
  (they restart them): `crew dev stop <ref>` first.
- **Refused while runners are alive** — the one thing crew blocks on besides a verify under
  running servers, because a dev server on top of an install still writing the same
  checkout is corruption, not a warning: `crew dev start`, `verify`, `setup`, `duplicate`
  of that worktree, `crew rm workspace <ws> <p>` while that project's runner is alive, and
  a second runner for the same project. The error names `crew setup
  status <ref>`; wait for it (`--wait`) and retry. Adding a new project to a busy worktree
  is fine — it is one more runner. `crew rm worktree` and `crew kill` stop the runners.
- `duplicate` is a new worktree of the same projects with the source's overrides copied
  before its runners start; ports are never copied.
- **Removals have a dry run.** `crew rm worktree <ref> --dry-run` and `crew rm workspace <ws>
  <p> --dry-run` remove nothing and list each checkout the removal would take with what is in
  it — uncommitted files, commits not on the base (the reflog keeps those, nothing else
  does), size; a direct member is the canonical checkout and is kept. `--json`: `{checkouts:
  [{ref, project, path, direct, missing, uncommitted, commits, size_bytes}], last}` — `last`
  means it is the workspace's last worktree, which goes only with `crew rm <ws>`. Show the
  user the cost before any removal.
- `crew ls bases <ws>` is the base table on its own (fetched now; `--json`: `[{project, base,
  current, behind, ahead, error?}]`, behind `-1` when unknown); `add worktree --pull` pulls.
- `rm worktree` returns at once: the checkout is renamed into `~/.crew/trash` and deleted in
  the background (a full Xcode build can be 100+ GB), and its `crew/<ws>/<wt>/<project>`
  branch is deleted from the repo (commits not on the base stay in the reflog). Disk comes
  back a little later — `crew trash` shows what is still clearing. `rm worktree
  check/<project>` removes a kept check.
- `migrate` moves pre-2.0 flat workspaces to the nested layout: backs up, prints the plan,
  moves checkouts with `git worktree move`. Always `--dry-run` first and show the user the
  plan; `--yes` applies without the prompt. `--dry-run --json` is the moves as
  `[{workspace, ref}]` (`[]` when there is nothing to migrate), the plan text on stderr;
  `--yes --json` is `{migrated: <n>}`, everything else on stderr.
