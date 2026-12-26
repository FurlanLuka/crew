# Repos and their dev servers

Adding, configuring and proving a repo; the contract its dev server must meet.

Older lines here say "project" for a repo, "workspace" for a project and "worktree" for a
workstream: the words before crew 8.0. The commands spelled that way still work; prefer the new
ones (`crew ls repos`, `crew add workstream`, `crew rm workstream`).

```
crew add project <name> <url> [--setup=<cmd>] [--env-cmd=<cmd>]                  clones into ~/.crew/projects/<name>
crew add project <url> [--setup=<cmd>] [--env-cmd=<cmd>]                         the same, named by the repo (…/store-api.git → store-api)
crew add project --scan                                                          --scan: <name>\t<path>\t<remote|->\t<known|new>
crew add project <name> --path=<dir> [--setup=<cmd>] [--env-cmd=<cmd>]           adopts a checkout you already have
crew add project <name> [--setup=<cmd>] [--env-cmd=<cmd>] [--path=<dir>]         re-run on an existing project updates it
crew rm project <name> [--keep-clone]                          the clone crew made goes to the trash; an adopted path is left alone
crew check repo <name> [--pull] [--no-smoke] [--wait]           one runner; crew setup status check/<name> watches it
crew check repo <name> [--status]
crew check repo <name> --status
crew check project <name> [--pull] [--no-smoke] [--wait]        the pre-8.0 spelling of check repo
crew check project <name> [--status]
crew check project <name> --status                               --status: <project>\t<none|running|passed|failed>[\t<verdict>][\t<when>][\t<recorded failure>]
crew dev add <repo> --name=<name> [--port=<port>] --cmd=<command> [--dir=<subdir>]     no --port: a process that does not listen — no $PORT, no URL, smoke = stays alive
crew dev add <repo> --name=<new> --rename=<old> [--port=<port>] [--cmd=<command>] [--dir=<subdir>]   rename in place; scoped bindings follow; --port=0 clears the port (does not listen)
crew dev rm <repo> <server-name>
crew dev setup <repo> [--apply --port=<port>]               <detected|added>\t<name>\t<command>
```

- **Since 8.0 these are repos.** `add project`, `rm project`, `ls projects` and `check project`
  are the pre-8.0 spellings of `add repo`, `rm repo`, `ls repos` and `check repo` — the same
  commands, with a one-line note at a terminal. `crew rm project <name>` is refused when
  `<name>` is also a project with workstreams: `crew rm <name>` removes that project, `crew rm
  repo <name>` the repo.
- Repo names: `a-z 0-9 -`, and not `worktree`, `workspace`, `url`, `host`, `port` — they
  are token words.
- **A project is its git remote.** The default is a **git URL** (`git@…`, `https://…`,
  `ssh://…`, `file://…` — the full URL, never `owner/repo`): cloned into
  `~/.crew/projects/<name>`, and the remote is what names the project in `ls projects`,
  in an export, on another machine. A bare path is refused — a checkout you already have
  is adopted with **`--path=<dir>`** (its own `origin` is its identity; one with no
  remote exports as config only). `crew rm project <name>` takes the clone crew made with
  it (to the trash; `--keep-clone` leaves it; a path of yours is never moved) and is
  refused while a workspace still lists the project or a check of it is kept — `crew rm
  workspace <ws> <name>` first. `gh repo list <owner> --json name,url` is where URLs come from
  when the user has `gh`.
- **`crew check project <name>`** proves the config reproduces from nothing: a fresh
  checkout of the canonical repo through the setup runner (mise → install → `env: <cmd>` →
  a smoke of its own servers) as the target `check/<name>`. Pass → the checkout, branch and
  record are removed; `crew setup status check/<name>` still shows the ✓ table. Fail → kept:
  `crew ls worktrees` lists `check/<name>` with what failed, `crew fix check/<name> --print`
  has the evidence, `crew setup logs check/<name> <name>` the install output; fix the
  project's config (`--setup`, `--env-cmd`, `dev add`) and `crew check project <name>
  --wait` again (replaces it from nothing; `crew verify check/<name>` re-runs in place and
  a pass removes it too). `crew rm worktree check/<name>` removes a kept one by hand. Run
  it after configuring a project and before `add workspace`; a failure there is the same
  failure every worktree would hit.
- `--setup` is the install command for a fresh checkout when the lockfile alone is not the answer
  (`make sync` for a repo that also pulls model weights). Without it crew detects `uv sync`, `pnpm install`,
  `yarn`, `bun install` (`bun.lock`/`bun.lockb`) or `npm ci` from the lockfile; `mise install` runs first
  either way.
- `--env-cmd` is the command that **writes** a fresh checkout's env files — `make get-env`,
  `npm run get-env`, whatever pulls from sops or a vault. Runs in the checkout after the
  install (so a get-env that is a package script or an installed tool works) as its own
  step `env: <cmd>` in `crew setup status`. The copied `.env` is the baseline it
  overwrites; a file it does not regenerate stays as copied. Ask for it when a README
  mentions secrets, sops, 1Password or a `get-env` target; most projects have none. **It
  must write files, not print values** — its output is the runner log and, on failure, its
  last lines go on the worktree and into `crew fix`'s prompt; credentials stay in the
  tool's own config, never in the command (it is exported). `verify` does not re-fetch
  (it re-installs only what failed); `crew setup <ref> <project>` is the refresh. Not run
  on a direct-mode member or with `--no-install`.
- `--path` on an existing project: the repo moved. Worktrees already made keep working.
- **`add project --scan`** lists the checkouts already on this machine — under `~/code`,
  `~/projects`, `~/dev`, `~/src`, `~/Developer`, `~/work`, `~/repos`, three levels deep;
  never `Documents`, `Desktop` or `Downloads` (macOS would ask the user), hidden folders,
  `node_modules` or git worktrees — with each one's remote and `known` when the pool has it
  (same path, or the same repo by another URL). It lists, it never adds: pick with the user,
  then `crew add project <name> --path=<dir>`. `--json`: `[{name, path, remote, known}]`.
- `crew check project <name> --status` is the check at rest without starting one: `none`,
  `running`, `passed` (verdict `passed`, or `install only` when it ran `--no-smoke`) or
  `failed` with its record. `--json`: `{project, state, verdict, at, smoked, health,
  projects}`. `crew setup status check/<name>` still shows a passed check's ✓ table too.
- `dev setup` detects one server from `package.json` (`dev`, else `start`) and prints it;
  `--apply --port=<p>` records it. It cannot know the port; nothing detected is an error
  naming the `dev add` line to run instead. `dev add` is the full form.
- A server without `--port` is a process that does not listen (a worker, a queue consumer):
  crew runs it in its window with no `PORT`, hands out no URL, and a smoke only checks it
  stays alive; a binding aimed at it is unresolved (`has no port`).
- `dev add --name=<new> --rename=<old>` renames a server in place — the bindings scoped to
  it follow (an `rm` + `add` would drop them), and every binding in the pool whose value
  names it (`{{<project>/<old>}}`, `.host`, `.port`, the old `{{url:…}}` spelling) is
  rewritten to the new name, named on a second line (`Rewrote … in: <project> <VAR>[
  (<server>)], …`); the old port, command and dir stand unless given. A taken new name is
  refused.
- `dev add` on an existing server name replaces it. The port is **reference only**: crew
  allocates a free port per worktree and passes it as `$PORT`; the configured one is what
  `.env` files and bindings are matched against.
- **The contract a project must meet:** its dev server binds `$PORT` (`next dev -p $PORT`,
  `--port $PORT`, `process.env.PORT`), and it reads sibling URLs from env vars — the ones
  bindings fill. A server that ignores `$PORT` shows as `not listening` in `crew dev check`
  and collides across worktrees; tell the user which command to change, do not work around
  it with overrides.
