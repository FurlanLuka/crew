# Set up

**Set up** is the half of crew's page where crew is configured: repos, workstreams, machines and
crew's own settings. Every form runs a `crew` command, so nothing here is out of reach
of the terminal (or of an agent). The other half is [Voice OS](voice-os.md), where you talk to the
sessions.

The examples use a store: `store-front` (the web app), `store-api`, `checkout-api` and `signals`.
Use your own repos.

## Contents

- [Opening it](#opening-it)
- [The board](#the-board)
- [A repo](#a-repo)
- [Checking a repo](#checking-a-repo)
- [A workstream](#a-workstream)
- [A new workstream](#a-new-workstream)
- [Setup with Claude](#setup-with-claude)
- [Machines](#machines)
- [Settings](#settings)
- [Moving to another machine](#moving-to-another-machine)
- [First run](#first-run)
- [On a phone](#on-a-phone)

## Opening it

```bash
crew
```

Bare `crew` starts crew's server if it is not running and opens the page in your browser. With no
terminal, over SSH or with `--no-open`, it prints the link instead. The page opens on **Home**:

![Home: Voice OS (3 active, 1 waiting on you) and Set up (2 projects on This Mac) side by side, and "Always open Voice OS" under them](../images/home/crew-home.png)

Pick **Set up**. Each card says what is waiting there ("2 things need you" is the board's problems
strip). Enter opens the highlighted one. Ticking **Always open Voice OS** skips Home when you open
the page fresh, once there is a workstream to talk to (the very first time, Home is the
[first run](#first-run));
the crew mark at the top left always brings you back to it, and Voice OS's settings turn it off.

Set up shows one machine at a time. The bar along the top has the crew mark, the **machine
picker** (This Mac, and any [other machines](#machines) — one with something broken shows it when
you open the menu) and the breadcrumbs of where you are. **Esc** goes up one breadcrumb.

## The board

The board is the machine's front page: what it has, and what needs you. A line under the
machine's name counts it up ("4 workstreams in 3 projects, over 3 repos. Nothing needs you.").

From the top:

- **Workstreams** and **Repos** — two tabs over one table, Workstreams first because that is
  where you work, with **New workstream** or **Add repo** beside them. A line under the tabs says
  what each one is.
- **Setup with Claude** — a box to ask the machine's Claude anything about setting it up. **Open**
  goes to the [whole conversation](#setup-with-claude).
- **The problems strip** — one row per thing that needs you: a workstream whose install or servers
  failed, or a repo whose check failed. Each row has **Fix** (the page where the failure is shown,
  with its evidence) and **Fix with Claude** (the same failure handed to Setup with Claude).
  Nothing broken, no strip.

**Workstreams** lists every workstream on the machine, grouped under its project: each project is a
heading with how many workstreams it has and **+ new**, and under it one row per workstream with
its repos (or its folder) and its state. A click on a row opens the workstream. With nothing set up
yet, the tab offers the three ways to start instead: **New workstream**, **Import** (from another
machine's export) and **Ask Claude**.

**Repos** lists every repo on the machine, one line each: its install, its dev servers with their
ports, the workstreams it is in, and its state — **Check** (never checked), check failed, or
ready. A long cell ends in "…" and shows the whole of it on hover; a list says its first entries and
how many more ("web :3000 · api :4000 +2", "store/main +1"). A click anywhere on a row opens the
repo; its own buttons do only their own thing. **Add repo** clones a git URL into crew's own
folder; **Folder** is there for a repo with no remote, and crew's copies then branch from your
checkout.

A repo with no dev servers (a library, infra) is a whole repo: nothing flags it, and its
sessions read, change and test its code like any other.

## A repo

Click a repo for its page: what crew recorded, one line per fact — its install and env
command, each dev server, each Environment variable, the workstreams it is in, where its code comes
from and where it is. A long value ends in "…" with the whole of it on hover.

![store-api's page, not checked yet, with Edit setup, Ask Claude and Check; under it what crew recorded, one line per fact: the env command, the api and worker dev servers, CORS_ORIGIN from store-front's URL, the store workstreams, its remote and its path](../images/setup/project.png)

When its last check failed, the page opens on that: the step it stopped at (checkout, install or
servers), the end of the log, and what it means ("its workstreams keep their code, and the repo
stays as it was set up"). **Fix with Claude**, **Edit setup**, **Check again** and **Full log**
sit under it.

**Remove repo** at the bottom takes it out of crew. It asks first, and says what goes with it:
a clone crew made goes to crew's trash, a folder you added is never touched. A repo that a
workstream still holds can't be removed; take it out of those workstreams first.

### Edit setup

**Edit setup** opens the repo's form:

![The form for store-front: the install detected from the lockfile, no env command, one dev server web running npm run dev on port 5173, and VITE_API_URL from store-api's URL in its Environment](../images/setup/project-form.png)

- **Install** runs in every new checkout of the repo. Empty means crew picks the package manager from the
  lockfile. The **env command** runs after it, for env files that come from a vault
  (`op inject -i .env.tpl -o .env`).
- **Dev servers** — a name, the command, the folder it runs in and a port. The command must listen
  on `$PORT`: every workstream gets its own port, and the one here is only a reference. A server with
  no port is a process that doesn't listen (a worker, a watcher). Renaming a server keeps its
  environment.
- **Environment** — variables crew sets wherever the repo is checked out, pointing it at the other
  repos of the same workstream. Pick the variable, where its value comes from (`store-api's URL`,
  its host, its port, or your own text with those inside it, like `ws://{{signals.host}}/rtc`) and
  which server gets it. Before you save, each line shows the value it would get in every workstream;
  one that can't resolve says why. In the terminal, `crew add binding <repo> --scan` proposes
  the `localhost` lines of the repo's `.env` files.

Save records it. Stuck? **Ask Claude** sends the
form's repo to Setup with Claude, which picks up from there. In the terminal, the Environment
is `crew add binding`.

## Checking a repo

**Check** (on the board) or **Check again** (on the page) proves the repo works from nothing: a
clean checkout, the install, then every dev server has to answer. The check page follows it step
by step while it runs. A pass is a green line on the repo; a failure stays on the repo's page
with its evidence until you fix it and check again. It touches nothing you work in — the check has
its own scratch checkout, cleared once it passes. Terminal: `crew check project store-api --wait`.

## A workstream

A workstream is one line of work: the repos it needs, each on its own branch and ports, and one
main session in Voice OS. Its page has its name and state, which project it is in, how many repos
and its size on disk:

- **Open in Voice OS** opens its main session. **New like this** starts a
  [new workstream](#a-new-workstream) with the same repos and values. **Rename** moves its
  checkouts and renames crew's branches; it is refused while its servers run or setup is busy with
  it. **Remove** is on the right.
- **Repos** — each repo with its branch (`crew/store/main/store-front`) and how it is held: **own
  copy** (its own checkout, the default) or **direct** (your checkout as it is, one workstream at a
  time, for a repo you never branch). **Add a repo to this workstream…** at the bottom adds one,
  with its install and servers tried like at creation. **Remove** next to a repo takes it out of
  this workstream only; the confirm says what goes (uncommitted files, commits not on the base, the
  space on disk) before anything is removed.
- **Dev servers** — one card for everything about its servers. Its top line says what is going on
  (running, a server that died, verifying, installing, a failed install) and has the buttons that
  fit: **Start**, **Stop**, **Restart**, **Verify**, or **Install again** after a failed install,
  and **Fix with Claude** whenever something failed. Under it each server, with its repo, its
  command and, while it runs, its URL. Click one and its log opens beside the list, following its
  output; a server that died opens its log by itself.
- **Verify** checks that each server comes up from scratch, and it happens right in the card: each
  server's line turns green as it answers, and its log is the output of that try. Servers that are
  running are stopped first (the card asks before it does), and they stay stopped after.
- While a workstream is being made or a repo installs again, the card lists its repos instead,
  each with the step it is on, and a repo's line opens what its install is printing. A failed
  install stays that way, with its output, until **Install again** or Claude fixes it.
- **Environment** — the values set for this workstream only, for every repo or one of them
  (`STRIPE_KEY=sk_test_…`). Each says what it replaces ("instead of store-front's value: store-api
  api's URL"): it wins over the repo's Environment, scoped values included. The form at the top of
  the card sets one, and **What each server gets** opens to show the final set, server by server.
  Terminal: `crew add override`.

**Remove** shows what would go first: its checkouts go to the trash, crew's branches are deleted
(commits not on the base stay in git's reflog) and its tasks are closed. Removing a project's last
workstream removes the project too, since a project is only the name its workstreams are grouped
under.

A folder workstream has no repos, so its page is the folder Claude works in.

## A new workstream

**New workstream** on the board, **+ new** under a project, or **New like this** on a workstream:

- **Project** and **Name** — pick a project or type a new one; a new name makes the project with
  this workstream. The line under them shows the ref and the branches it makes
  (`store/latency · branches crew/store/latency/<repo>`).
- **Start from** — **Repos** (the ones ticked below, default settings), **Like main** or like any
  other workstream of the project (the same repos and values, new branches), or **A folder** (no
  repos: Claude works in a folder you have, with crew's instructions — unlike a plain session,
  `chat/<id>`, which Voice OS's **New session** makes as a bare conversation).
- **Repos** — tick the ones this line of work needs, each with its dev servers, and pick **own
  copy** or **direct** for each. Two workstreams of one project can hold different repos.
- **Pull the bases first** fast-forwards each repo's base branch before branching (it never touches
  a branch you have checked out).

**Create workstream** takes you to the new workstream's page, where its Dev servers card follows
crew's runners: each repo with the step it is on (checkout, install, servers tried), then its
servers as they answer. A repo that fails stops there with its output and **Fix with Claude**; the
others keep what they have. Terminal: `crew add workstream store/latency store-front store-api`,
`--like=store/main` or `--dir=<folder>`.

## Setup with Claude

Each machine has its own Claude for setting up: a Claude Code session in your home folder with the
crew CLI, always on, one conversation.

![Setup with Claude adding store-front and store-api: each crew command it ran, a green "recorded" line under the ones that recorded something, and its answer that store/main is set up](../images/setup/chat.png)

Ask it anything you would do in the forms, or what you don't know how to do: "add the signals repo
to crew and give it a workstream", "why does store-api's install fail?", "check this machine". It
reads the repo, works out the install and the dev servers, asks only what it can't know, and
records it with crew commands. Each crew command that recorded something gets a **✓ recorded**
line, taken from the command it ran — not from what Claude says about it.

It is drawn with the same pieces as a session in Voice OS: its steps, the reply as it arrives (with
a caret), a bar while it compacts its context, and the sub-agents it has running. What it waits on
is docked at the foot of the card, right above where you type, as Voice OS docks it above the voice
bar: a question with its options as rows, **Something else…** for your own answer and **✕** to
decline it; a plan to approve or change; a permission as Allow / Always allow … / Deny (or **Deny and
say why…**); a `/clear` or `/compact` to confirm. Words you send while it works wait in the queue under the ask —
**▲ now** sends one at once, **✕ cancel** drops it — and go in order when the turn ends; **Stop**
stops the turn. **Fix with Claude** and **Ask Claude** anywhere in Set up start here, with the
failure or the form already said.

While Claude works on a workstream, that workstream shows beside the chat: its Dev servers card, live,
so you see servers stop, restart and answer as Claude changes things, and their logs a click away.
It picks the workstream up from the crew commands Claude runs and the messages you send, and moves
when Claude moves to another one; **Fix with Claude** from a workstream opens it at once. **×** closes
it until the next workstream is named.

Type **@** in the box for this machine's workstreams and repos: pick one and its name goes into
your message, spelled as crew spells it.

It is not part of voice: what you type goes straight to the setup session, never through Voice OS's
kernel; Voice OS never routes your words to it, speaks for it or shows its questions, and no button
here has a word to say. On another machine, its chat is that machine's setup session, and its
questions are answered the same way.

## Machines

The machine picker's **Add a machine…** sets one up: install crew on that computer or VM (`crew
server remote` there checks it is ready); then give its **SSH address** (what `ssh <host>` logs
into with no password) and a **Name**, and press **Connect without Claude**, or **Connect with
Claude** to have Setup with Claude do it. [A remote machine](../tutorials/3-remote-machine.md) has
the whole path.

A machine's page says how it is reached, which crew it runs and what is on it — each repo with
its state and how many workstreams hold it. **Check with Claude** asks that machine's Claude to look at the
connection, tools, disk and repos; **Rename** and **Remove machine** are there too. Everything
else in Set up — the board, the forms, Setup with Claude — works on another machine the same way
as on this one: pick it in the picker. A machine that runs an older crew says so in place; crew
updates it from here.

![This Mac's machine page: crew 6.10.0 runs here, Check with Claude, and store-front and store-api in 2 workstreams each](../images/setup/machines.png)

## Settings

![Settings on This Mac: crew v6.10.0 up to date; This machine with Server IP 192.168.1.20, SSH host dev-mac, an empty Proxy domain, HTTP port 80 and HTTPS 443, proxy answering, Save and Trust on other devices; Disk with Trash (3 removed checkouts, 2.1 GB) and Empty now, Left behind and Clean up; Move to another machine with Export… and Import…; crew's log](../images/setup/settings.png)

- **Backups** — crew's records and its binaries, never your checkouts, newest first. **Back up
  now** takes one (`crew backup`). **Restore…** on one says what it would do and asks first:
  crew's server and its dev servers stop, the backup's records and that crew and Voice OS go
  back, and crew starts again on the old version while the page reconnects. Terminal: `crew ls
  backups`, `crew restore <id>`.
- **Update** — on This Mac's settings, when a newer crew is out. crew's server keeps running until
  you restart it; other machines are updated from here after. A build from source says so: `crew
  update` replaces it with the latest release.
- **This machine** — the server IP (how other devices reach it), the SSH host (your ssh config
  alias for it) and the proxy domain and ports, for named URLs for every server that open on your
  phone too. **Trust on other devices** shows how to trust crew's certificate, once per device.
- **Disk** — **Trash** is removed checkouts waiting to be deleted (crew empties it in the
  background; **Empty now** does it now). **Left behind** is what crew can clear: old checks, logs
  of removed workstreams, stale locks. crew sweeps these on its own at most hourly; **Clean up**
  runs it now. Both say what they will remove before they do.
- **Move to another machine** — **Export…** and **Import…** (below).
- **crew log** — the end of crew's debug log on that machine.
- **Uninstall** — stops every dev server and crew's server, and removes crew. Your config and
  checkouts in `~/.crew` stay, so a reinstall picks up where you left off; **Uninstall and
  purge…** deletes them too. Either wants the word typed first. It ends on a "crew is uninstalled"
  screen.

## Moving to another machine

**Export…** (Settings) is its own page: tick projects and the repos their workstreams hold come
along; repos in no workstream are ticked on their own. A repo with no git remote goes as setup only,
and the other machine points it at a folder. The page says what goes with the file (repos by
remote, their install and env commands, dev servers, bindings, each project's workstreams and
their repos) and what stays (checkouts, ports, the values set per workstream, .env files), and **Save crew-export.json** downloads it.

![Export: the store project ticked with store-front and store-api under it, each going by its remote, what goes with the file and what stays on This Mac, and Save crew-export.json](../images/setup/export.png)

**Import…** on the other machine takes the file (drop it, or choose it) and shows crew's plan with
every choice up front:

![Import's first step: drop crew-export.json here, or Choose a file, with the File, Choose and Getting it ready steps above](../images/setup/import.png)

- **Needs a choice** — a repo with no remote: **Point at a folder** or **Skip**. A name taken by
  a different repo here: **Import as store-api-2**, **Replace mine** (offered only when no
  workstream here holds yours) or **Skip**. A clone folder already taken: point at a folder, import
  under another name, or skip.
- **Will be done** — the clones. A repo you already have checked out in your code folders is
  cloned too: crew keeps its own copy, so its branches never land in yours.
- **Projects** — each is made with its workstreams. One whose repo is skipped or renamed
  can't be made (crew makes a workstream from its repos' exported names) and says so. An export
  from crew 7.x still imports; each of its workspaces comes in as a project with one workstream,
  `main`.
- **Already here** — folded; kept as they are, or **Replace mine** with the export's setup.

**Import** stays off until every choice is made (Skip counts), then runs everything at once: the
repos, then each project's workstreams, with its install shown the way the first run shows it. A replace
asks first. It ends on **Open Voice OS** (the first workstream's main session) or **Go to the board**.
Terminal: `crew import <file>` prints the same plan (`found` is a checkout you already have), and
`crew import <file> project <name> --path=<dir>` uses it for that repo instead of a clone.

## First run

The first time crew's page opens on a machine, Home is the first run: the crew wordmark and three
ways in.

- **Import** opens [Import](#moving-to-another-machine) with an export from another machine or a
  teammate.
- **Set it up step by step** goes through the three steps below, each on its own screen.
- **Skip** goes straight to Set up, where an empty board offers the same ways to start, or Setup
  with Claude does it for you.

The first run shows once. Whichever way you pick, Home is the launcher from then on, even if you
later remove every workstream. A machine that already had workstreams when crew got this never sees
it.

![The first run's repos step: store-front and store-api found as git checkouts on this Mac, both ticked, each cloned from its remote](../images/setup/first-run.png)

1. **Pick your repos.** crew lists the git checkouts in your usual code folders (`~/code`,
   `~/projects`, `~/dev`, `~/src`, `~/Developer`, `~/work`, `~/repos`). Tick the ones you work on:
   each is cloned fresh from its remote into crew's own folder, and yours is never touched (one
   with no remote is used where it is). **Add by URL** or **Add a folder** for anything else.
2. **Make a workstream.** Give it a project (the first repo's name to start with) and a name
   (`main`); the page shows the session it makes (`<project>/<workstream>`). **Create** runs
   `crew add workstream` with the ticked repos.
3. **Getting it ready.** Each repo is checked out, its `.env` copied and installed, one row per
   repo. It moves on by itself; an install that fails stays on screen with its last lines, **Fix
   with Claude**, **Retry** and **Continue**.

![The first run's last screen: store/main is ready, 2 repos checked out and installed, with Open Voice OS and Go to Set up](../images/tutorials/ready.png)

Then **Open Voice OS** opens that workstream's main session, or **Go to Set up** opens the board. A
repo's dev servers, when it has any, go on its **Edit setup** form, or Setup with Claude works
them out. crew's own state says where the steps start, so repos added with a terminal `crew add
repo` are already there, and reopening the page while the workstream installs comes back to its
progress.

## On a phone

The page works at phone width: the toolbar, the strip and the forms stack, and the tables scroll
sideways.

![The board on a phone: Setup with Claude stacked under the tabs and the table scrolling sideways](../images/setup/board-phone.png)

To reach it from a phone, set the proxy domain in Settings and trust crew's certificate on the
phone ([Other devices](../concepts.md#other-devices) has the details).

More: [Tutorial 1](../tutorials/1-install-and-first-worktree.md) (the same steps, on the page and as commands) · [Voice OS](voice-os.md) ·
[every command](../commands.md)
