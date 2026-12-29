---
name: crew
description: >
  How to drive crew, the CLI that runs workstreams of repos: what is checked out, dev servers and
  their URLs and logs, env bindings, tasks, opening a dev server or Chat on a phone or iPad, crew's
  server and its page (Chat, once called Voice OS), remote machines, updates, disk. Use whenever the
  user mentions crew, a workstream, workspace or worktree, dev servers, bindings, a proxy or Tailscale
  URL, debug notes or crew's page, and before starting a server, installing or running repo scripts
  while $CREW_REF is set.
user-invocable: true
---

# crew

Everything crew does is a command. `--json` works on any of them, in any position; lists are
tab-separated otherwise. Under `--json` progress goes to stderr; stdout is the document. Run the command
instead of guessing state. This page is the everyday part; the table under "Look it up" says which file has
the rest, and `crew help <cmd> [<sub>]` settles any doubt.

## Words

- **Repo**: a git repo crew knows (`crew ls repos`), with its dev servers and bindings.
- **Workstream**: one line of work, `<project>/<workstream>`. It has its own checkout of each of its
  repos, its own ports and its own overrides. **This ref is what commands take.** A bare
  `<project>` works when it has one workstream.
- **Project**: only the name workstreams are grouped under.
- **Task**: `<ref>#<n>`, work beside the workstream's main session, in a throwaway copy.
- **Binding**: which env var of a repo holds a sibling's URL. crew fills it in at start.

Before 8.0 a repo was a "project", a project a "workspace", a workstream a "worktree". Those
commands still work; write the new ones.

## Where am I?

Run `echo $CREW_REF` and `echo $CREW_TASK` first, spelled like that (a task's guard refuses other
spellings). What you may do depends on them; a task has both set.

| You are | You may | You leave alone |
|---|---|---|
| **A main session** (only `CREW_REF` set) | servers, installs, env and checks of that ref, through crew | other workstreams' checkouts; `npm run dev` and the like by hand |
| **A task** (`CREW_TASK` set) | edit in your own copy, which has no install and no `.env`; `crew ls …`, `crew task ls`, `crew server logs` | installs, every `crew dev`, `setup`, `verify` and `fix` (their `status` and `logs` too), `crew run` (it runs in the main checkout), root, the main checkout. Ask with `ask_main`, or say what you need with `set_status` |
| **Neither** | anything here, naming the ref each time | |

A task's guard reads the text of the command, so a script or commit message that merely
mentions a refused command is refused too. Write it to a file with the Write tool, then run the file
or `git commit -F <file>`. Do not reword a refused command to get past the guard.

**The user may be dictating.** Names arrive misheard. Match a name you do not know against
`crew ls workstreams`, `crew ls repos` and `crew task ls`; act on the one clear match and say which you took, ask when
two fit. "Proxy solo" or "proxy review" is the proxy plugin (`proxy:solo`, `proxy:pr-review`),
not crew's dev proxy.

## Every day

**What is there, what is running**
```
crew ls workstreams                 every workstream, its repos, running or stopped
crew dev status [<ref>]             servers, ports, URLs
crew task ls [<ref>]                open tasks and their status
crew server status --json | grep -o '"healthy": *[a-z]*'   crew's own server, up or not
```
Bare `crew server status` prints links that sign in: do not read it into a session.

**Start, and prove it works**
1. `crew dev start <ref>` (`restart` when it runs; add `--proxy` when `crew dev status` shows hostnames, not
   `localhost`, or those URLs stop working). Relay `left alone` and `!` lines word for word:
   that is where a wrong URL shows before it fails.
2. `crew dev check <ref> --wait`. It waits for each server to listen, die or run out of time, and
   exits 1 on a failure. No `sleep`, no `curl` loop.
3. `died` or `not listening`: `crew dev logs <ref> <server> --lines=80`, or `crew fix <ref> --print` for
   all the evidence at once. Fix, restart, check again.

`<server>` is the server's name from `crew dev status`, not the repo's. A server that never listens
usually ignores `$PORT`: fix its dev command, not the env.

**Run a script, a migration or tests against this workstream**: `crew run <ref> <repo> -- <command>`. It adds
crew's bindings and overrides, nothing from `.env`; a var bound to one server needs `<repo>/<server>`. Before a
migration, know which database it reaches (never print the URL), and ask when it is not a local one. Never paste
`crew env` into a file; the values are for now only.

**Wrong URL between repos**: `crew env <ref> <repo>` shows what resolved; `crew ls bindings <repo>`
whether the link exists; `crew add binding <repo> --scan` proposes it. Then restart.

**Another line of work on the same repos**: `crew add workstream <project>/<name> --like=<ref> --pull`,
then `crew setup status <ref> --wait`. It installs in the background, one runner per repo; without
`--wait` the exit code is 2 while running, 1 failed, 0 clean. A `✗`: `crew fix <ref> --print`, fix the
cause, `crew verify <ref> <repo> --wait`.

**A new repo**: `crew add repo <name> <git url>` (`--path=<dir>` for a checkout they have), `crew dev add
<repo> --name=… --port=… --cmd="…"`, `crew check repo <name> --wait`, and only then
`crew add repo <ref> <name>`. The `setup` skill walks through it with the user.

**Work for another workstream, or the user is in the wrong session**: `crew task add <ref> "<title>"
--body=-` with everything needed to start cold: the goal, the decisions made, branch, files, what is
left. Inside Chat the `open_task` tool does the same. It waits until the user starts it; say so.

**Open it on a phone or iPad**. Two different things; ask which when unclear. If it worked before or "won't
open", find out why before changing a setting: the `open-on-device` skill for a dev server, `crew server
tailscale` and `crew server phones` for Chat.
- *A dev server's page*: `crew dev restart <ref> --proxy`, relay the URLs. Off the home network, or
  with nip.io blocked: `crew config set server_ip $(tailscale ip -4)` first (ask), then
  `crew dev restart <ref> --proxy`; the device needs Tailscale on too, in the same tailnet.
- *Chat itself*: `crew server tailscale serve`, then `crew server phones add --name=<name>`. The
  link it prints signs in, once shown: give it to the user and nowhere else.

**A problem in Chat the user flagged**: `crew server debug-notes`, then `crew server debug-notes show <n>`
for the note and the log around it, then `crew server logs --since=… --until=…`. Take the notes one by one
and say which are fixed, which are not, and why. In crew's own repo its `debug-notes` skill does this.

**Try a crew branch**: `crew server dev push` from its checkout, `crew server dev status` to follow.
**Update**: `crew update --check`, `crew update`, then `crew server restart`. On a dev build the update puts the
release back in place of the branch: ask first. The plugin with these skills updates on its own
command: `claude plugin update crew@crew`.

**Disk**: `crew trash`, `crew clean --dry-run`, `crew ls worktrees --size` (slow), then
`crew rm workstream <ref> --dry-run` for one that is done.

## Never

- **Restart, stop or push crew's server without a yes.** `crew server restart|stop`, `crew server dev push`
  and `crew restore` end every running session on it, yours included if you run in Chat. Say that when
  you ask; "restart it" counts as the yes only from someone who has been told.
  Before crew 8.2.2 a restart asked from a session could leave the server down: the user runs it in a
  terminal instead.
- **Probe with `--help`.** Use `crew help <cmd>`. Older crews ignore the flag and run the command.
- **Follow a log.** `crew dev logs … -f` and bare `crew debug` never return. Use `--lines=N`, `--tail=N`.
- **Show a secret.** Override values, binding values that hold a password or key, API keys, the token in a
  sign-in link, a phone link. A key goes in on stdin, by the user: `pbpaste | crew server keys set soniox`. One pasted into the chat is in the
  transcript now: say so and suggest replacing it, without repeating it.
- **Remove without showing the cost.** `--dry-run` first for `rm workstream`, `rm repo <ref> <repo>`,
  `clean`, `kill`, `restore`, `migrate`; say what is uncommitted or unmerged, then ask. Ask before `trash
  empty` and `uninstall` too.
- **Run what takes over the terminal**: bare `crew` at a terminal, `crew launch`, `crew claude`, `crew open`. Give
  the user the exact line.

The machine is shared by every session on it. Before several heavy runs at once (installs,
builds, browser tests), look at `free -m` and at what else runs; out of memory, Linux
kills other people's work, not only yours.

## Look it up

Read the one file the question needs.

| For | Read |
|---|---|
| Every read command with its output columns, the model in full, records migrating | [references/read-state.md](references/read-state.md) |
| Adding a repo, `--setup`, `--env-cmd`, dev servers, `crew check` | [references/repos.md](references/repos.md) |
| Binding templates, scope per server, precedence, overrides | [references/bindings.md](references/bindings.md) |
| Creating, verifying, fixing, renaming, removing; backups | [references/workstreams.md](references/workstreams.md) |
| Task statuses, budgets, limits, reports, saved tools | [references/tasks.md](references/tasks.md) |
| What was done or decided earlier (`crew changelog search <words>…`), adding earlier conversations (`backfill`) | [references/changelog.md](references/changelog.md) |
| `dev` commands, the proxy, HTTPS, other devices | [references/dev-servers.md](references/dev-servers.md) |
| Launching; the server: keys, machines, phones, Tailscale, dev push, logs | [references/server.md](references/server.md) |
| Export and import | [references/moving.md](references/moving.md) |
| `clean`, `doctor`, `ps`, `kill`, `config`, `update`, `uninstall` | [references/housekeeping.md](references/housekeeping.md) |
