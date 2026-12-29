# How crew works

The model behind every command: what a repo, a project and a workstream are, how services find each other,
how crew proves a copy works, and what happens when it doesn't. For the commands themselves see
[commands.md](commands.md); to get going see [the first
tutorial](tutorials/1-install-and-first-worktree.md), or [Setup and settings](guides/setup.md) for what the
page has.

## Repos, projects, workstreams

A **repo** is a git repo in a global pool. Its git remote is its identity and the path is crew's
clone, and it carries its dev servers, bindings and optional setup and env commands. `crew ls
repos` lists them.

A **workstream** is one line of work, with the ref `<project>/<workstream>`. It holds its own
repos, each as a git worktree on branch `crew/<project>/<workstream>/<repo>` with a copied `.env`
and an install, or held direct (the repo's own checkout, one workstream at a time). It reserves
ports for every server, keeps its overrides, and has one **main session**: the Claude session with
the real checkout and the dev servers. A workstream can also be just a folder (`--dir`), with no
repos, for a session that works somewhere crew doesn't manage.

A **project** is only the name workstreams are grouped under. It is made with its first
workstream and goes with its last, and no command creates one. Two workstreams of one project can
hold different repos.

```bash
crew add workstream store-front/main store-api store-app     # names checked first, then one runner per repo
crew add workstream store-front/payments --like=store-front/main --pull
crew add repo store-front/payments checkout-api
crew rm repo store-front/payments store-app
```

`--like` copies another workstream's repos and overrides, and `--pull` fast-forwards the base
branches first. `crew add repo` and `crew rm repo` change one workstream and leave the others
alone. Before 8.0 a workspace held the repos and every worktree had all of them; the old command
words (`add workspace`, `add worktree`, `ls worktrees`, `add project`) still work as aliases and
print a note with the new spelling.

## Tasks and tools

A **task** is `<ref>#<n>`, "task 7" for short. It is an agent working beside the main session in a scratch
copy of the workstream's repos: a git worktree of each on `task/<id>` from the main checkout's HEAD, and
nothing else, no `.env`, no install, no ports. Servers and installs belong to the main session, so a task
session that tries one is refused. When the work is done the task sets its status to Done; it hands its work
over (`crew task hand`) only when you ask, and closing it (`crew task close`) trashes the copy and deletes
its branches, keeping any branch not merged yet. A task opened from another workstream's session reports
back there as a done task when it closes, on whichever machine that is. A budget (`--budget`) or a number of
rounds (`--rounds`) stops a task at the limit and leaves it waiting on you.

A **tool** is a saved prompt with a name (`crew tool add`), run in the main session or as a new
task. crew remembers which one it was last.

Sessions talk to each other in two ways only: they ask (a read-only copy of the other session
answers from what it knows and its files) and they open tasks.

## The changelog

Each workstream has a **changelog**: one entry per piece of work, whichever session did it, the main one or
a task. crew's server records what Chat's sessions do as they do it (your words, what the session told
you, commits, pull requests, merges, releases), with no model. Each session says with every
reply which piece of work the reply belongs to, and crew takes that mark out before you see it. When the work changes, goes quiet or
ends, Claude Sonnet writes the entry's title, summary and steps on your own Claude login.

An entry is in progress, left unfinished or done. It follows the work and not the session: a task handed
over goes on in the main session's hands as the same entry. Finished work picked up again is a new entry that names the one it
continues. `crew changelog search` finds old ones, in the workstream, its project or everything on the
machine, and sessions use it when you mean something from before.

What was done before the changelog began can be added: `crew changelog backfill` has Claude Sonnet read the
conversations Claude Code still has of the workstream and make entries of them.

Your corrections win over what Claude writes. The files are in `~/.crew/changelog/`, readable by
you only, one folder per workstream. They stay until you delete them (`crew changelog rm`, **Delete** on
the page, or `crew uninstall --purge`): a renamed workstream takes its changelog along, and a removed one
leaves it behind, read-only and still searchable.

## What a repo needs

crew stays out of your code. Two things:

1. **The dev server binds `$PORT`.** crew allocates a port per server per workstream and runs
   the command with `PORT=<n>` set — `next dev -p $PORT`, `uvicorn --port $PORT`,
   `process.env.PORT`. A server added without `--port` is a process that does not listen — a
   worker — and runs with no `PORT` and no URL. The `--port` you configure is a reference for scans and conflict
   checks, not what runs. A server that ignores `$PORT` collides with its siblings and shows
   as `not listening`.
2. **Sibling URLs come from env vars**, read at start, never hard-coded. Those are what
   bindings fill.

Optional: `--setup="make sync"` when the lockfile alone does not install the checkout (mise, then `uv sync`
/ `pnpm install` / `yarn` / `bun install` / `npm ci` are detected on their own), and
`--env-cmd="make get-env"` when the checkout's env files come from sops or a vault — it runs in the checkout
after the install, over the `.env*` and `.local*.env` files crew copied in. It must write files, not print
values: its output is logged with the install's.

## Bindings

A binding lives on the repo that needs the value: *this variable, computed like this*.
A value with no template in it is a literal — the repo-wide default for every workstream,
which a workstream override (`crew add override`) still beats. Secrets never go in bindings;
they are exported.

| Template | Becomes |
|---|---|
| `{{store-api}}` | `http://localhost:<port>` — the repo's one server |
| `{{store-api.host}}` · `{{store-api.port}}` | `localhost:<port>` · `<port>` — for `ws://…/rtc`, or just the number |
| `{{checkout-api/worker}}` | a named server, when a repo has several |
| `{{worktree}}` · `{{workspace}}` | the workstream's and the project's names — `agent-{{worktree}}` |

```bash
crew add binding store-app --var=API_URL --url=store-api
crew add binding store-app --var=RTC_URL --value='ws://{{signals.host}}/rtc'
crew add binding store-app --scan --apply        # propose from its .env, add the clear ones
crew ls bindings store-app --check=store-front/payments
```

A monorepo is one repo with several dev servers, and its web app rarely wants the same
siblings as its worker: bind for one server with `crew add binding mono/web --var=API_URL
--url=store-api`. A binding on the bare repo reaches every server; one on `mono/web`
only that window, and wins there over the repo-wide one on the same var. `crew env
<ref> mono/web` shows what that server gets; `crew add binding mono/web --scan` reads
the env files under the server's `--dir`.

At `crew dev start`, per variable: a workstream **override** wins, then the **binding**, else the
variable is left as the repo loads it. A template that only partly resolves is left alone
whole. Env files are read, never written. After the URLs, start prints what was left alone and
`!` blocks for anything pointing at a port that belongs to someone else — crew warns, never
blocks, but this is where a wrong URL shows up before it fails at runtime.

`crew env <ref> <repo>` shows the resolved table (the repo-wide set on stdout; a
var bound for one server only is named there and shown by `<repo>/<server>`); `crew run
<ref> <repo>[/<server>] -- make eval` runs anything with exactly that env.

## Checking the servers

`crew dev start` returns as soon as the panes are up. `crew dev check <ref> --wait` watches
each server until it listens on its port, dies, or a minute passes, and says what became of
it: `running` (with how long it took), `died` (last log lines attached), or `not listening`.
Not listening is a failure when some binding points at that server (crew handed out a dead
URL) and only a note when nothing does (a queue worker registered with a port). crew's page
does the same after a start — rows read `starting…` until each has its verdict.

## Proving a repo

`crew check project <name>` is the same pipeline a workstream gets — checkout, mise, install,
env command, a smoke of the repo's servers — on a fresh checkout of the canonical repo,
before the repo joins any workstream. A pass removes the checkout and leaves the ✓ table
under `crew setup status check/<name>`. A failure keeps it as `check/<name>`: `crew ls
workstreams` lists it, `crew fix check/<name> --print` has the evidence, `crew verify
check/<name>` re-runs it in place, `crew check project <name>` again replaces it from
nothing, `crew rm workstream check/<name>` removes it. `crew check project <name> --status` is
where a check stands without starting one.

## Making a workstream

`crew add workstream` returns at once. It records the workstream, reserves its ports, and starts
one **runner per repo** — a window of tmux session `crew-setup-<project>--<workstream>` — each doing
checkout (with the repo's git hooks off — a hook written for your checkout does not get to
fail crew's) → `.env` → install → a smoke of that repo's own servers, with the same
patience as `dev check --wait`. Wall clock is the slowest repo, not the sum.

```
$ crew setup status store-front/payments
  ✓ store-api     checkout 1s · npm ci 11s · smoke store-api 2s
  ✗ store-app     checkout 1s · pnpm install — exit 1
  ▸ checkout-api  checkout 1s · ▸ uv sync
```

Every runner writes its verdict the moment it has one, so `store-app`'s failure is on the
workstream — and in `crew fix --print` — while `checkout-api` still installs. `crew setup
status` exits 2 while anything runs, 1 once stopped with a failure, 0 otherwise; `--wait`
stays to the end. `crew setup logs <ref> <repo>` is what an install is printing. Creation
prints the table as it stands and returns; crew's page (bare `crew`) follows it live. A runner that
vanishes (a killed window, a reboot) is recorded as interrupted, never as verified.

Each server is smoked on its own: siblings' URLs resolve (ports were reserved first) but
nothing answers on them, so a server that exits when its upstream is unreachable reads `died`
with the connection error in its evidence.

## When something fails

Creation never stops halfway: each failure is recorded on the workstream with its stage and
evidence (an install's last thirty lines, a dead server's log tail, `not listening` on a
port). `crew ls workstreams` shows it, and so does the workstream on crew's page, with fix and
verify next to it.

- `crew fix <ref>` opens Claude in the workstream with every issue, its evidence and the env
  anomalies in the prompt. `--print` (or no terminal) writes that prompt to stdout instead —
  for the agent that is already there. With servers running it adds what `dev check` finds.
- `crew verify <ref> [<repo>…]` finishes what is missing, re-runs failed installs,
  smoke-starts, and clears the record on a pass — per repo, so `crew verify <ref>
  store-app` re-checks the one you fixed and leaves the rest alone. Nothing else clears it.
- While runners are alive, `dev start`, `verify`, `setup`, `duplicate` and `rm repo
  <ref> <repo>` of that workstream refuse — a dev server on top of an install writing the same
  checkout is corruption, not a warning, and a repo cannot leave while its runner still
  records on it. It is the one refusal besides a verify under running servers.

## Other devices

`crew dev start <ref> --proxy` also serves every server at
`http://<server>--<project>--<workstream>.<lan-ip>.nip.io` through one reverse proxy on `:80`. A URL that
opens here but not on a phone is almost always DNS refusing `nip.io` or a different network —
`crew help dev start` has the two-minute test; `crew dev proxy status` says whether the proxy
is actually answering. Tailscale users: `crew config set server_ip $(tailscale ip -4)`.

A phone or tablet gets Chat through a link of its own, `<base>/phone/<key>`, made in Settings
(`crew server phones add`) and saved to its home screen. crew keeps only the key's hash, and
revoking the phone (`crew server phones rm <id>`) cuts it off on its next request. The base is
crew's page on your tailnet when `crew server tailscale serve` shares it there (HTTPS from anywhere,
nothing to trust), else crew's proxy on the same network, after the phone trusts crew's
certificate. A phone can turn on notifications for when a session needs you: crew's server encrypts each
for that phone and hands it to the phone's own push service (Web Push), so nothing of crew's is reachable
from the internet for it.

## Another machine

A repo is its git remote; the path is where crew keeps the clone. `crew export --all`
writes the repos by remote (with servers, bindings, setup, env command — no paths) and
each project's workstreams with the repos they hold to one file — never checkouts, ports or
overrides. A 7.x export (bundle version 2) still imports. `crew import
<file>` on the other side shows the plan — what is here, what would be cloned into
`~/.crew/projects`, what needs a path — and `project <name> [--path | --replace | --name]` (a repo) and
`workspace <name> [--pull] [--wait]` (a project and its workstreams) apply it one item at a time, or `--all`
at once; Setup walks the same plan with you on the page (`export -` and `import -` are the bundle on stdout
and stdin). A repo you already have on disk gets a second clone unless you point
at it; a checkout with no remote exports as config only. A project import makes its workstreams exactly the
way `crew add workstream` does — base table, `--pull`, one runner per repo, failures recorded — so what you
get on the second machine is as current and as checked as on the first.

## crew's server

Bare `crew` starts crew's **server** — one process in tmux session `crew-server`, on a
remembered port — and opens its page, [Chat](guides/chat.md). `crew server`
is its status, `crew server start|stop|restart` its lifecycle (`crew voice …`, the old name,
works for good). It is not a dev session: `crew dev stop` and `crew kill` leave it alone.
Without a terminal, over SSH or with `--no-open`, `crew` prints the link instead of opening
it; on a remote machine it says the main is where to open crew.

**Setup**, a Claude session in your home directory with the crew CLI, does the setup work: "make a workstream
in store front for the search fix". There is one for all your machines (`crew server machines run <id> --
<command>` is how it runs crew on another one), and the workstream it is installing shows beside it. The page
also has a view of every workstream, repo and machine, with a form to add each, and crew's settings: updates,
backups, addresses, disk. All of it runs crew commands and nothing else, so the CLI and the page can never
disagree; nothing is removed without showing what it costs first. A value for one workstream (an override) is
set there and goes to crew alone, never to a session. The terminal keeps one interactive view, for launching:
`crew launch`.

## Chat

Chat is crew's page, where you work with your sessions. crew's server holds one main session per
workstream, and its tasks, runs them through the Claude Agent SDK on your own Claude Code login, and Chat
shows them as cards you click, type to and, with three AI keys of your own, talk to. [The Chat
guide](guides/chat.md) is how to use it; this is the model underneath.

- **Sessions.** A workstream's main session runs in its checkout, opened with the same
  orientation prompt `crew claude` gets, and an active one resumes where it left off after a
  restart. A task's session (`<ref>#<n>`) runs in the task's scratch copy and is started when
  you open the task. Setup is neither: it runs in your home folder, always, and
  there is one for every machine. Dev servers belong to each workstream's main session.
- **Typing and talking.** What you type goes to the session on screen, word for word, and
  nowhere else; nothing in between decides what it means. What you say is matched to the page's own actions
  first, and goes to the session when it is no request. "By the way" to a working session asks
  aside, a throwaway fork that answers beside the work. Dictation only
  fills the box: you send what it heard yourself. Sessions still open each message with a short
  `<spoken>` line, which the page shows as the message's first line; the narrator in the server's
  `src/announce/` words a finished turn, with Claude Haiku, as the news Chat shows. The session you talk
  to by voice says that line aloud itself, as soon as it is written, and asks its questions aloud too.
- **Permission modes.** Each session has its own mode, picked on the chip by its text box or with
  `/mode`, and kept across restarts: **Auto** (the default; Claude Code's auto mode,
  where routine steps go ahead and its own safety check blocks what looks risky), **Plan**
  (plans, changes nothing; an approved plan returns to the mode before it), **Ask** (every
  permission comes to you) and **Skip** (Claude Code's skip-permissions,
  refused when Claude runs as root). In Auto a blocked action is shown with its reason; **Allow
  once** approves exactly that one retried call and then auto mode is back. Plans
  (`ExitPlanMode`) and questions (`AskUserQuestion`) always wait for you. Setup stays in
  Auto, and a hook of crew's asks you before a destructive command there.
- **Active sessions and names.** Only **active** sessions run: crew's server runs their Claude and
  starts them again after a restart (a remote's when its link is up). An inactive session has no
  process; you browse it on the page and activate it there. Deactivating stops it and keeps its
  conversation for next time. The
  **Sessions** list gathers them from every machine. A name you give a session replaces its crew ref everywhere
  on the page. Both are the page's preferences, not crew state: they have
  no crew command, and crew never sees them.
- **Other machines.** crew's server can drive the sessions of another machine's workstreams — a VM, a second
  computer. That machine is a **remote**: `crew server remote` there starts a daemon that runs only the
  sessions (no page, no keys) and outlives any connection. Your Mac is the **main**:
  `crew server machines add <ssh host>` (or **Add machine** on the page), and it connects with
  `ssh <host> … crew voice _attach`, so the host only needs to be reachable with your keys — LAN, VPN or an
  SSH alias, its choice. Its sessions show under the machine (`store-vm:store-front/main`), its dev servers
  are its own crew's, and a dropped link stops nothing there: the main reconnects, catches up from a
  snapshot. A machine is a main or a remote, never both. [The guide](guides/chat.md#other-machines) has the
  steps.

**Where its state lives.** `~/.crew/voiceos/`: `token` (the page's sign-in, owner-only), `sessions.json`
(which Claude session each workstream resumes), `active.json`, `names.json`, `modes.json` (each session's
permission mode), `colors.json` (each session's color), `machines.json` (written by `crew server machines`),
`notes/<project>.md` (notes from earlier releases, which crew no longer reads),
`media/` (images sessions showed, swept after 30 days), `attachments/` (files you attached, 30 days),
`secrets/` (secrets one session copied for another, gone when it stops) and `logs/` (the log and your debug
notes). A remote keeps its own under `~/.crew/voiceos/remote/`. The binary is `~/.crew/bin/voiceos`, and the
voice keys and `push.json` (the phones' notifications) are in `~/.config/crew-voiceos/` (owner-only, never in the environment: an exported
`ANTHROPIC_API_KEY` would switch every Claude Code session to per-token billing).

## Removal

`crew rm workstream` returns at once: it closes the workstream's tasks, its checkouts move to
`~/.crew/trash` and a background delete clears them (a full build can be 100 GB); each
`crew/<project>/<workstream>/<repo>` branch is deleted from its repo (commits not on the base stay
in the reflog). Removing a project's last workstream removes the project. `crew trash` shows what
is still clearing.
`crew rm repo <name>` takes the clone crew made from a URL with it (to the trash;
`--keep-clone` leaves it; a checkout of yours is never moved) — refused while a workstream
still holds the repo, and the refusal names each `crew rm repo <ref> <repo>` that would free it.

Every crew command sweeps leftovers at most once an hour — failed checks older than a week,
runner files, dev logs and route files of workstreams that no longer exist, task files and scratch
copies nothing records, stale locks, the
trash. `crew clean [--dry-run]` runs it now and adds `git worktree prune` on every repo.

## Backups and restore

`crew backup` copies crew's records and binaries to `~/.crew/backups/<id>/`: the pool, the
project files, tasks, tools, settings and the server's state, never clones, checkouts, trash, logs,
media, secrets or the changelog, which a restore leaves as it is. `crew ls backups` lists them. The 8.0 migration takes one before it changes
anything, and every `crew update` keeps the binaries it replaces under `~/.crew/bin/previous/`
(the last three).

`crew restore [<id>] [--version=<v>]` goes back to a backup, the newest one when no id is given.
It runs in tmux (`crew-restore`): it stops the dev servers, trashes the checkouts made since the
backup, puts the records back, installs that backup's crew and server (downloading that release
when the backup kept no binaries), restores each remote the same way, and starts crew's server
again if it was running. `--dry-run` prints the plan and changes nothing; `--wait` stays to the
end.

## Agents

Any agent with a shell can drive crew. [`skills/crew/SKILL.md`](../skills/crew/SKILL.md) is
written for one: the everyday flows, with every command and its output columns in the files under
`references/` beside it, and `crew help
<command>` is authoritative. Nothing needs a terminal except the launch view (`crew launch`)
and two commands that replace the process (`crew claude`, `crew open`); those print the data
alternative when asked without one.

**Inside a workstream.** Every launch (`crew claude`, `crew edit`, the page) opens Claude with an
orientation prompt: the repos and their paths, own-copy/direct framing, and a `## crew` section —
you are in `<project>/<workstream>`, drive the servers with `crew dev …`, read logs with `--lines`, run
tests through `crew run`, `crew fix <ref> --print` when something is recorded. `CREW_REF` is
in the environment. `crew start <ref>` prints the same prompt for any other agent.

## Claude Code plugin

```
/plugin marketplace add FurlanLuka/crew
/plugin install crew@crew
```

Needs the `crew` binary installed (above). Ships the reference skill, a `crew` agent that
plain-language asks route to (*"what's running?"*, *"start store-front/payments with the
proxy"*), and five guided skills that trigger on their own or as `/crew:<name>`:

| | |
|---|---|
| `setup` | which repos, dev servers, bindings — builds the workstream and checks it |
| `import` | where the export is, then each repo's decision (path, clone, replace) with you |
| `status` | workstreams, running servers with their check verdict, recorded issues |
| `where-are-we` | this session's work: done, left, what needs you, and whether it is merged, released, installed |
| `open-on-device` | a dev server on a phone, iPad or another computer, and why its `--proxy` URL fails there |

## Settings and the debug log

Settings (`crew config set`): `server_ip` (LAN IP for proxy URLs, auto-detected), `domain`
(custom proxy domain, needs wildcard DNS; default `<server_ip>.nip.io`), `proxy_port` (80),
`proxy_https_port` (443, `-1` off — the proxy's HTTPS, from crew's own CA; `crew dev proxy trust`
shows how to trust it on each device),
`ssh_host` (for `crew code`). `~/.crew/debug.log` holds every git, tmux, install and editor
command crew ran; binding values are never logged. `~/.crew/update-check.json` remembers the
last background check for a newer release (at most once a day; `crew update` always checks
fresh).

crew's server has no settings of its own in `crew config`: its state is in `~/.crew/voiceos/` and
its voice keys in `~/.config/crew-voiceos/` (see [Chat](#chat)); `crew server keys` shows
which keys are set, and `crew server logs` reads its log.
