# Housekeeping

Disk, leaks, updates, settings, uninstall.

Older lines here say "project" for a repo, "workspace" for a project and "worktree" for a
workstream: the words before crew 8.0. The commands spelled that way still work; prefer the new
ones (`crew ls repos`, `crew add workstream`, `crew rm workstream`).

```
crew clean [--dry-run]                                  <kind>\t<path>\t<removed|would remove|pruned|would prune|failed: <reason>>  |  nothing to clean
crew doctor [--install [--yes] [--with-claude]]         <name>\t<ok|missing>\t<required|optional>\t<why>\t<install>
crew trash [empty]
crew ps [--json]
crew kill [--dry-run]
crew config show | crew config set <key> <value> | crew config refresh
crew debug [--tail=<n>]                                  bare: follow the log; --tail prints and returns
crew update [--check]                                   --check: crew v<current> — v<latest> is available (crew update) | up to date (latest v<latest>) | crew (dev build[ <sha>]) — a dev build, never offered an update (latest release v<latest>)
crew uninstall [--purge] [--yes]
crew help [<command>] [<subcommand>] [--json]
```

- `doctor` says whether tmux and git (required) and Claude Code (optional) are there and how to get
  them; exits 1 when a required one is missing. `--install` asks, then installs; without a terminal
  it needs `--yes` (`--with-claude` adds Claude Code). The first crew command that needs tmux or git
  offers it once at a terminal.
- `clean` is the sweep every crew command runs at most once an hour, now, plus `git
  worktree prune` on every pool repo: failed checks older than seven days, runner files /
  dev logs / route files of worktrees and checks that no longer exist, stale lock files,
  the trash. Kinds: `check`, `setup`, `logs`, `routes`, `lock`, `trash`, `prune`. Nothing
  outside `~/.crew` is ever removed; a live dev or setup session keeps its slug's files.
  `--dry-run` first when the user asks what it would do.
- `ps` lists crew's tmux sessions and processes that leaked out of them; `kill` stops every
  session and reclaims the leaks (never anything with a live parent) and prints how to
  restore — crew's server is listed as `kept` and never stopped. `--dry-run` first.
- `update --check` installs nothing: `--json` `{current, latest, available, dev, error?, line}` (`line` is
  the text form); offline is `available: false` with the error, not a failure. A dev build is never
  `available` and says `dev: true` — `crew update` replaces it with the latest release; a crew ahead of the
  latest is up to date (`update` never downgrades). `update --json` is `{from, to, updated}`. `update` never
  restarts crew's server.
- `config set` keys: `server_ip`, `ssh_host`, `proxy_port`, `proxy_https_port`, `domain`. A changed
  `server_ip`, `domain`, `proxy_port` or `proxy_https_port` takes effect on the next
  `dev start|restart --proxy`. `refresh` rewrites the managed tmux config.
- `uninstall --purge` deletes every checkout — confirm with the user first; `--yes` skips
  crew's own prompt.
