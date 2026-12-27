# Setup and settings

You set crew up by asking for it. **Setup** is a session that is always there in [Chat](chat.md),
first in the list, and it does the setup work: adding repos, working out how they run, making
workstreams, looking after your machines. What crew holds has its own pages, with a short form for
the few things that are quicker to fill in, and everything here is also a `crew` command.

The examples use a store: `store-front` (the web app), `store-api`, `checkout-api` and `signals`.
Use your own repos.

## Contents

- [First run](#first-run)
- [The Setup session](#the-setup-session)
- [Workstreams](#workstreams)
- [A new workstream](#a-new-workstream)
- [Repos](#repos)
- [Checking a repo](#checking-a-repo)
- [Machines](#machines)
- [Settings](#settings)
- [Moving to another machine](#moving-to-another-machine)
- [When Setup can't answer](#when-setup-cant-answer)

## First run

```bash
crew
```

Bare `crew` starts crew's server if it is not running and opens the page in your browser. With no
terminal, over SSH or with `--no-open`, it prints the link instead. The first time, a row over the
page takes you through setting up your first project, on the real page:

1. **Get ready.** Every session is Claude Code on your own login, so the page checks that it is
   installed and signed in, and shows the command to run when it isn't. Voice keys are optional:
   Soniox gives you dictation, and Jev and Anthropic beside it let you talk to the page. **Skip, I'll
   type** goes on without any; Settings has them later.
2. **Add your first repo.** Tell Setup which one, in your own words, or press a sentence it offers: it
   finds the repos on this Mac and asks which to start with, or clones one from its Git link. While it
   works, **Checks** opens beside it with each thing it checks and what came of it. One repo is enough
   for now: a project can hold several, and you can add the others later.
3. **Dev server.** If the repo has one, Setup starts it and the row goes on once it runs and Setup has finished. If it has
   none, press **Continue without one**; to add one later, tell Setup how it starts.
4. **Talk to Claude.** Press **Open** with the project's name when you are ready, or say "open it" or "open the store front": its own session opens,
   and you can talk to Claude about the repo. Nothing opens by itself before that.

![The first run's first step, Get ready: Claude Code is installed and signed in, and Soniox, Jev and Anthropic can each take a key](../images/crew/first-run.png)

![The second step, Add your first repo: Setup with an empty box and the sentences to start with, "Find the repos on this Mac and help me set up the first one" first](../images/crew/first-repo.png)

The row follows what crew has, so you can reload or come back later and it is where you were. It sets up
a project on this Mac; one Setup makes on another machine does not move it on. **Skip
setup** leaves it at any step and opens [Home](chat.md#home), where **Set up your first project**
starts it again for as long as there is no workstream.

A machine that already had workstreams never sees the first run, and neither does a phone.

## The Setup session

Setup is a Claude Code session in your home folder with the crew CLI. There is one, for every
machine you have, and it is one long conversation. It can't be closed, deactivated or put in a
group. **Ask Setup** on [Home](chat.md#home) opens it, and so does "open Setup".

![Setup after adding store-front and store-api: each crew command it ran, a green "recorded" line under the ones that recorded something, and its answer that the store is running](../images/crew/crew.png)

Ask for what you want, or what you don't know how to do: "make a workstream with store-front and
store-api and start its dev servers", "why does store-api's install fail?", "rename store/wrk1 to
search". It reads the repo, works out the install and the dev servers, asks only what it can't
know, and records it with crew commands. Each command that recorded something gets a
**✓ recorded** line, taken from the command it ran and not from what Claude says about it.

- **While it sets something up**, **Checks** opens beside the chat by itself: whether the repo is added,
  its dev server, whether it installs and runs from a fresh copy, then the workstream's own install and
  servers. One that failed says why, with **Ask Setup to fix it**. Close it and it stays closed; **Checks**
  at the top of Setup brings it back while Setup works on it or something in it failed. On a phone nothing
  opens over the conversation, the button does.
- **It asks before anything destructive.** Removing, cleaning up, restarting crew's server and the
  like show you a permission card first, whatever Claude thinks of them. This catches a misheard word
  or a mistake. It is not a wall: Setup's shell runs as you, like every session's. It needs Claude
  Code 2.1.211 or newer; on an older one these commands are refused and Setup says to update.
- **It never takes a secret.** Keys, tokens and passwords go in on the page: a workstream's values
  under [Environment](#workstreams), API keys in Settings → **Voice**.
- **Code changes go to a workstream.** Ask Setup for one and it opens a task there, which waits until
  you start it.

From any other card, "ask Setup to…" sends Setup the rest without leaving where you are. Buttons and
rows marked **Ask Setup** elsewhere on the page put a sentence in Setup's box for you to finish; the
ones that need nothing more, such as **Ask Setup to fix it**, send it.

![The Setup session installing store/wrk1 again, with Checks beside it: its own copy installing](../images/crew/installing.png)

## Workstreams

Settings → **Workstreams** (or "show my workstreams") lists every workstream on every machine, by
project, with a failed install, a failed check or a server that died marked in red. **Open** shows
one beside the list.

![The Workstreams page: store/main running, store/wrk1 stopped and Build box's store/main running, with New workstream at the top right](../images/crew/workstreams.png)

![store/main beside the list: Open its session, then Running, 3 of 3 listening, with Stop and Restart, its three servers, and Environment and Change or remove folded under them](../images/crew/workstream.png)

- **Open its session** opens its main session in Chat. **Activate its session** starts it first, when
  it isn't active.
- **Its dev servers.** The top line says what is going on and has the buttons that fit: **Start** and
  **Verify** while they are stopped, **Stop** and **Restart** while they run, **Install again** after
  a failed install, and **Ask Setup to fix it** whenever something failed. Click a server for its log,
  which follows; a server that died opens its log by itself. **Verify** tries each server alone, from
  scratch, and checks that it answers. An address is a link only where it opens: a `localhost` one is
  plain text on your phone, or when the servers run on another machine, with a way to ask Setup to
  change that.
- **Environment**, folded, with how many values are set here. A value for this workstream only, for
  every repo or one of them (`STRIPE_KEY=sk_test_…`). It wins over what the repo has. The page shows
  what it replaces and never the value itself, and it is never sent to a session. **What each server
  gets**, under it, is each server's variables and where each comes from. Terminal: `crew add
  override`.
- **Change or remove**, folded. Another repo in it, one just like it or a new name are sentences for
  Setup: press one and finish it. **Remove…** shows what would go first: uncommitted files, commits
  not on the base, size on disk and open tasks. Its checkouts go to crew's trash and crew's branches
  are deleted (the commits stay in git's reflog). Removing a project's last workstream removes the
  project too.

## A new workstream

Ask Setup, or press **New workstream**: the machine (when you have more than one), the repos it
needs, a name, and a project (the group it is listed under, worked out from the repos until you type
one). **Create** pulls each repo's base branch, then checks out, installs and tries the servers of
every repo in the background, and the workstream opens beside the list so you can follow it. A repo
that fails stops there with its output; the others carry on.

![New workstream beside the list: Machine, store-front and store-api ticked, the name search, and the project store](../images/crew/new-workstream.png)

Ask Setup for anything the form doesn't have: a folder with no repos, a repo held **direct** (your
checkout as it is, one workstream at a time), or one like another workstream. Terminal: `crew add
workstream store/latency store-front store-api`, `--like=store/main` or `--dir=<folder>`.

## Repos

Settings → **Repos** lists what crew knows about each repo, on each machine. **Open** shows what is
recorded: where it is from, its install, its dev servers, the variables that point it at other repos
(names and where they come from, never a value) and the workstreams that hold it.

![store-api beside the Repos page: its remote, install, env command, api and worker servers, CORS_ORIGIN from store-front's URL, and the workstreams it is in](../images/crew/repo.png)

**Add a repo** takes a git link or a folder. A link is cloned into crew's own folder and yours is
left alone. A folder is used where it is. Then **Ask Setup to set it up** on its card, and it
works out the install, the servers and the environment, and checks it.

![Add a repo beside the Repos page, with a git link and the name taken from it](../images/crew/add-repo.png)

What Setup records, in case you'd rather say it exactly:

- **Install** runs in every new checkout. Left empty, crew picks the package manager from the
  lockfile. The **env command** runs after it, for env files that come from a vault
  (`op inject -i .env.tpl -o .env`).
- **Dev servers**: a name, the command, the folder it runs in and a port. The command must listen on
  `$PORT`: every workstream gets its own, and the one recorded is only a reference. A server with no
  port is a process that doesn't listen (a worker, a watcher).
- **Environment**: variables crew sets wherever the repo is checked out, pointing it at the other
  repos of the same workstream (`store-api's URL`, its host or its port). In the terminal,
  `crew add binding <repo> --scan` proposes the `localhost` lines of the repo's `.env` files.

A secret the repo needs in every workstream belongs in the **env command**, read from your vault, or is
set on each workstream under [Environment](#workstreams). Never in a binding: those are exported.

A repo with no dev servers (a library, infra) is a whole repo: its sessions read, change and test
its code like any other. Changing or removing a repo is a sentence to Setup; the rows on its card
start it for you. A repo a workstream still holds can't be removed.

## Checking a repo

**Check it installs** on a repo's card (**Check it still installs** once it has passed) proves it works from nothing: a clean checkout, the
install, then every dev server has to answer. The card follows it step by step. A failure stays on
the card with the end of its log and **Ask Setup to fix it**. It touches nothing you work in.
Terminal: `crew check repo store-api --wait`.

## Machines

Settings → **Machines** lists the machines your sessions run on, each with why it isn't connected
when it isn't. **Add a machine** takes its **SSH address** (what `ssh <host>` logs into with no
password) and a **Name**; run `crew server remote` there first. **Remove…** only stops driving it:
what is on it stays. [A remote machine](../tutorials/3-remote-machine.md) has the whole path.

![Machines beside Settings: This Mac and Build box connected, and Add a machine with an SSH address and a name](../images/crew/machines.png)

The other pages cover every machine: Workstreams and Repos list them all, the forms ask which one,
and Setup works on any of them when you name it ("start the store on Build box"). A machine that runs
an older crew says so in place; crew updates it from here.

![The Setup session adding the store on Build box: the crew commands it ran there, each recorded line ending in "on store-vm"](../images/crew/machine-crew.png)

## Settings

The gear at the right end of Chat's top bar. Phone, voice and what you can say are in
[the Chat guide](chat.md#settings). The rest is crew's own:

- **Updates.** Which crew this Mac runs, and **Update** when a newer one is out (its row in Settings
  says so). crew's server keeps running until you press **Restart crew's server**; other machines
  are updated from here after.
- **Backups.** crew's records and its binaries, never your checkouts, newest first. **Back up now**
  takes one. **Restore…** says what it would do and asks first: crew's server and its dev servers
  stop, the backup's records and that crew go back, and the page reconnects on the old version.
  Terminal: `crew ls backups`, `crew restore <id>`.
- **Addresses and proxy.** The server IP (how other devices reach this machine), its SSH host, and
  the proxy's domain and, folded, its ports, for named URLs that open on your phone too. **Trust on
  other devices** shows how to trust crew's certificate, once per device.
- **Disk.** **Trash** is removed checkouts waiting to be deleted (crew empties it in the background;
  **Empty now…** does it now). **Left behind** is what crew can clear: old checks, logs of removed
  workstreams, stale locks. crew sweeps these at most hourly; **Clean up…** runs it now, and says
  what goes first.
- **Uninstall crew** stops everything crew runs and removes it. Your config and checkouts in
  `~/.crew` stay unless you pick **Uninstall and delete everything…**. Either wants a word typed.

Addresses and Disk ask which machine when you have more than one. Restoring and uninstalling are
done from the Mac, never from a phone.

![Addresses and proxy beside Settings, after Trust on other devices: the address to open on the other device, with the certificate's fingerprint](../images/crew/network.png)

## Moving to another machine

Ask Setup: "export my crew setup", then on the other machine "bring my crew setup over from another
machine". It walks the plan with you and asks where it can't decide: a repo with no remote, or a
name taken by a different repo. The export holds repos by their git remote, their install, servers
and environment, and each project's workstreams. Checkouts, ports, the values set per workstream and
`.env` files stay.

In a terminal it is `crew export` and `crew import <file>`, which prints the plan and changes
nothing until you say what to import ([every command](../commands.md)).

## When Setup can't answer

Setup is a Claude session, so it needs Claude Code. When Claude Code isn't installed, or Claude
stopped, its card says why, with **Restart**. Signed out, out of usage or offline, the reason comes as
Claude's own answer in the conversation. The pages, the forms, dev servers, updates and backups
don't go through Claude and keep working. And if the page itself won't open:

```bash
crew server logs      # what crew's server says
crew fix store/main   # a Claude in the terminal, on what failed
crew restore          # go back to the newest backup
```

More: [Tutorial 1](../tutorials/1-install-and-first-worktree.md) (from nothing to two copies running) ·
[Chat](chat.md) · [every command](../commands.md)
