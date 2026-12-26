# What crew has: the model and every read

The model in full, and each command that reads, with its output columns. A few in the list also
change things (`add`, `rm`, `set`, `off`, `empty`, `start`, `stop`, `restart`, `push`, `send`): those follow
the rules under "Never" in SKILL.md.

**Since crew 8.0 the nouns are repos, projects and workstreams.** A **workstream** (ref
`<project>/<workstream>`) is one line of work: it owns its own repos — each a checkout of its
own (or a repo held directly), its ports, its overrides — and is what every ref-taking command
works on. A **project** is only the name workstreams are grouped under: it is made with its
first workstream (`crew add workstream <project>/<name> …`) and goes with its last
(`crew rm workstream`). A **repo** is what the pool holds (`crew ls repos`; "project" in the
older words). Two workstreams of one project can hold different repos; `crew add repo
<ref> <repo>…` / `crew rm repo <ref> <repo>` change one workstream only. A **folder
workstream** (`--dir=<folder>`) has no repos — a plain Claude session in a folder; the chats
of 7.x are these, under the reserved project `chat`. The old spellings keep working and map
onto the new ones: `add workspace <ws>` (a new `<ws>/main`; on an existing one, repos to
every workstream), `add worktree` (`add workstream --like`), `rm workspace <ws> <p>` (a repo
out of every workstream), `rm worktree`, `rename worktree`, `ls workspaces`, `ls worktrees`,
`ls projects` (= `ls repos`), `chat add|rm`, `ls chats`. Below, "workspace" and "worktree" in
the older lines mean project and workstream.

**Records migrate on their own** (`crew migrate` does it now): when crew's server or a remote
daemon starts, and on any command when no server is up — with a backup first (`crew ls
backups`). Until then 8.0 reads the old records and refuses changes; `crew server restart`
is the fix when a running 7.x server holds them.

- **Project** — a repo in the global pool, identified by its git remote: name, the path of
  crew's clone (or an adopted checkout), dev servers, **bindings**, optional setup and env
  commands, all shared by every workspace it appears in.
- **Workspace** — membership: which projects, each as a worktree or direct. Config only.
- **Worktree** — one working copy of a workspace's projects: a git worktree per project under
  `~/.crew/workspaces/<ws>/<wt>/<project>`, branch `crew/<ws>/<wt>/<project>`. Owns its
  reserved **ports** (kept across restarts) and its **overrides**.
- **Ref** — how you name a worktree: `<ws>/<wt>`, or bare `<ws>` when it has one worktree.
  `ws--wt` is the slug crew uses in hostnames, log dirs and tmux sessions; never type it.
- **Binding** — `{var, template[, server]}` on a project: which env var crew computes and
  how, so a project finds its siblings on the ports crew allocated — for every server of the
  project, or for one of them. Resolved against the worktree's
  ports at `crew dev start` and exported into each server's env. Env files are read, never
  written. `bindings.md` has the grammar; `docs/concepts.md` ("Bindings") has the why.

## Reads

```
crew                                                       start crew's server if needed, open its page (the user's)
crew [--no-open]                                           prints the link instead: crew is running: <url>
crew workspace                                             the workspaces table + "configure in the browser: run crew"
crew project                                               the projects table + the same line
crew ls workstreams [<project>]                            <ref>\t<repos, or [<title> · ]folder <path>>\t<running|stopped>
                                                         --json: [{ref, project, workstream, title?, path, repos: [{name, mode}], dev_running, installing, health?, wires}]
crew ls repos                                              <name>\t<path>\t<remote|->   (= ls projects)
crew ls backups                                            <id>\t<version>\t<at>\t<size>   --json: [{id, version, at, files, bytes}]
crew ls workspaces                                         <name>\t<n> projects\t<worktree>,<worktree>   --json adds projects[{name, mode}], wires[{var, from, to, ok}]
crew ls worktrees [<workspace>] [--size]                   <workspace>/<worktree>\t<path>\t[<size>\t][dev|installing][\t<recorded failure>]   --json adds issues[], installing
crew ls projects                                           <name>\t<path>\t<remote|->
crew ls bindings <repo> [--check=<project>[/<workstream>]] [--preview]   <var>\t<server|->\t<template>[\t<resolved value>][\t→ <preview>]
crew ls bases <project>                                  <project>  <base>  <n behind origin/<base>|up to date>[   (checkout is on <branch>)]
crew ls overrides <project>/<workstream>                   <key>\t<value>
crew ls chats [--json]                                     chat/<id>\t<name>\t<folder>
crew chat add [--dir=<path>] [--name=<name>] | rm <id>
crew chat add [--dir=<path>] [--name=<name>]               added\tchat/<id>\t<folder>
crew chat rm <id>                                          removed\tchat/<id>\t(the folder <folder> is untouched)
crew show <project>[/<workstream>]                         <name>\t<path>\t<worktree|direct>
crew dev status [<project>[/<workstream>]]                 <workspace>/<worktree>\t<server>\t<port>\t<url>
crew dev show <repo>                                    <server-name>\t<port>\t<command>[\t<dir>]
crew env <project>[/<workstream>] <repo>[/<server>]     <VAR>=<value>
crew ps [--json]                                           <kind>\t<pid>\t<session|cwd>\t<command>
crew trash [empty]                                         <path>\t<size>\t<n> entries\t<note>  |  <path>\tempty
crew config [show|set|refresh]                             bare: show
crew config show                                           <key>\t<value>
crew dev proxy [status|trust [--install]|stop]            <up|up (not listening)|down>\t<domain>\t<port>\t<status url>\thttps <up|not listening|off>\t<https port>
crew debug [--tail=<n>]                                    <date> <time> [<category>] <message>
crew server [start|stop|restart|status|logs|debug-notes|notes|keys|remote|machines|discord|phones|tailscale|dev] [--no-open]   <up|up (not answering)|down>\t<port>\t<localhost url>\t<proxy url>
crew server start [--no-open]      crew server stop      crew server restart [--no-open]      crew server status
crew server keys [status] | crew server keys set <soniox|jev|anthropic>   <name>\t<missing|set (<file|env>)>\t<path>
crew server keys status
crew server logs [--since=] [--until=] [--cat=<c,…>] [--level=<debug|info|warn|error>] [--grep=] [--lines=<n>] [--machine=<id|name|main,…>] [--exclude=<…>] [--json]
                                                         <ts>\t<machine>\t<level>\t<cat>\t<msg>\t<other fields as JSON>
crew server debug-notes [--since=] [--until=] [--grep=] [--lines=<n>] [--json]   <n>\t<at>\t<view>\t<text>
crew server debug-notes show <n> [--around=30s] [--json]   debug note <n>\t<at>\t<view>, the note's parts, then log <from> … <to>: and the log rows
crew server notes [<project>|--all] [--since=] [--grep=] [--lines=<n>] [--json]   <workspace>\t<date time>\t<text>
crew server remote [status|stop]                            <up|down>\t<version>\t<busy|idle>\t<socket>
crew server machines [ls] | add <ssh host> [--name=<name>] | rm <id> | rename <id> <name> | run <id> -- <crew command>   <id>\t<name>\t<host>\t<status>
crew server machines ls      crew server machines add <ssh host> [--name=<name>]      crew server machines rm <id>      crew server machines rename <id> <name>
crew server machines run <id> -- <crew command>          that crew's own output and exit code (255: the SSH connection failed)
crew server discord setup [--guild=<id>] [--text-channel=<name|id|voice>] [--channel=<name|id>] | status | channels | send [--text=<message>] [--file=<path>]… | off
crew server discord setup [--guild=<id>] [--text-channel=<name|id|voice>] [--channel=<name|id>]
                                                         server: <name> (<id>) / messages: #<name> (<id>) | <voice channel>'s chat (<id>) / ready: crew server discord send posts there
crew server discord status [--json]                         <field>\t<value>
crew server discord channels [--json]                       <id>\t<name>\t<text|voice>[, voice channel][, messages go here]
crew server discord send [--text=<message>] [--file=<path>]…   sent to <#channel | the voice channel's chat>: <link>
crew server discord off                                     removed\t<path>
crew server phones [ls] | add [--name=<name>] | rm <id>    <id>\t<name>\t<created>\t<device|->\t<last_seen|->
crew server phones ls [--json]                              <id>\t<name>\t<created>\t<device|->\t<last_seen|->
crew server phones add [--name=<name>] [--json]             <link> / <name> (<id>) via <Tailscale|the dev proxy|localhost>: …
crew server phones rm <id>
crew server tailscale [status] | serve | off                <check>\t<value>
crew server tailscale status [--json]                       <check>\t<value>
crew server tailscale serve                                 https://<host>
crew server tailscale off                                   removed\t<path>
crew server dev push [--dry-run] | status
crew server dev push [--dry-run]                            <machine>\t<goos>_<goarch>|skipped: <why> / Pushing <version> to every machine; …
crew server dev status [--json]                             <version> from <source>: <phase> / <machine>\t<goos>_<goarch>\t<state>
```

- `ls worktrees` is "what do I have checked out". `--size` walks every file — slow on a
  worktree with a full build inside; say so before running it on a big one.
- `env` prints resolved `KEY=VALUE` on stdout (eval-able); the table and anything left alone
  go to stderr. Values are point-in-time — resolve at run time with `crew run` instead of
  pasting them anywhere.
- `dev status` with no ref covers every worktree; a bare workspace means all its worktrees. A
  `!` line on stderr means a proxied worktree's proxy is down.
- Logs print and return: `dev logs <ref> <server> [--lines=N]`, `debug --tail=N`. Never `-f`
  or bare `debug` — they follow forever and you would hang. `dev logs` and `setup logs` take
  `--json`: `{ref, server|project, lines: []}`, the lines clean of terminal escape sequences. Read
  by you rather than a terminal, plain output is clean too, and the values crew exported show as `…`.
- `debug --tail=N` is the last N lines of crew's own log (every git/tmux/install command it
  ran, with errors); `--json` parses them into `{at, category, message}`. Bare `debug` follows.
