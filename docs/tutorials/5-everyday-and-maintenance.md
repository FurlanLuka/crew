# Everyday work and keeping things tidy

By now you have a couple of workstreams. This is the rest of what I do day to day to look after
them, one short section each. It's the `store` project from
[tutorial 1](1-install-and-first-worktree.md) again, with `store/main` and `store/wrk1`. Most of it
is a sentence to Setup. [Setup and settings](../guides/setup.md) describes every page in full.

## Workstreams

A new workstream is one line of work: the repos it needs, each on its own branch and ports. I ask
for it: "make a workstream called latency with just store-api". It doesn't have to hold every repo.
**New workstream** under Settings → **Workstreams** does the same with a form.

"Add store-front to store/latency" puts another repo in, with its install and servers tried, and
"take store-front out of store/latency" takes it out of that workstream only.

Once I know what a workstream is for, I give it a name that says so: "rename store/wrk1 to
store/search-fix". That moves its checkouts and renames crew's branches, so
`crew/store/wrk1/store-api` becomes `crew/store/search-fix/store-api`. Its ports, its values, its
tasks and any recorded failure go with it. It's refused while its servers run or it is installing,
so stop them first. A branch you already pushed keeps its old name on the remote, and an editor or
shell you had open on the old folder still points there.

**Remove…**, under **Change or remove** on a workstream's card, doesn't remove anything straight away. It first shows what each
checkout would lose: uncommitted files, commits that aren't on the base branch, its size on disk and
open tasks. Confirming stops its servers, closes its tasks, moves the checkouts to crew's trash and
deletes crew's branches. Commits that weren't on the base stay in git's reflog if you need them
back. Removing a project's last workstream removes the project too.

![Remove store/wrk1? on its card: each repo with its uncommitted files, commits not on its base and size, and two open tasks closed with it](../images/crew/remove-workstream.png)

Asked to remove something, Setup says what would be lost and you get a permission card before it
runs. A misheard word can't delete work.

## A value for one workstream

A repo's environment computes a value for every workstream. Sometimes one workstream needs something
else: a copy that should talk to a shared staging API, or a test key only one copy needs. That's
**Environment** on the workstream's card. I type `VITE_API_URL=https://staging.example.com`, pick
**store-front** instead of **every repo** in the menu under it, and press **Set value**.

The line then says what it replaces, and never the value itself. It goes to crew and to no session,
so this is the place for a secret; don't paste one to Setup. A value set here wins over the repo's
own, including one for a single server. **×** on the line takes it away. Servers read it on their
next start, so press **Restart** after.

## A binding for one server

A repo's environment reaches every server of that repo. A binding can also go to one server, which
is how a monorepo's web app and its worker get different values: "give store-api's worker, and only
the worker, STORE_URL from store-front's URL". On the worker that wins over a repo-wide line of the
same variable. **Environment** on a workstream's card shows it, under **What each server gets**.
[How crew works](../concepts.md#bindings) has the precedence spelled out.

## Checking a repo from nothing

When a repo's install, env command or servers change, I want to know that a clean checkout still
comes up, without touching any workstream I work in. **Check it still installs** on the repo's card
(Settings → **Repos**) does exactly that: a scratch checkout of its own, the install, the env
command, and every dev server has to answer.

![store-api's card beside the Repos page, with Check it still installs under what crew recorded](../images/crew/repo.png)

The card follows it step by step. A pass clears the scratch checkout away. A failure stays on the
card with the end of its log and **Ask Setup to fix it**, and marks the repo in the list until it
passes.

## Moving to another machine

"Export my crew setup" makes one file: repos by git remote, their install and env commands, dev
servers and bindings, and each project's workstreams with their repos. Checkouts, ports, the values
set per workstream and `.env` files stay behind.

On the other machine, "bring my crew setup over from another machine" takes it from there. Setup
shows the plan before it does anything and asks where it can't decide, like a repo with no remote or
a name already taken by a different repo. An export from crew 7.x brings each workspace in as a
project with one workstream, `main`.

In a terminal it's `crew export` and `crew import <file>`, which only prints the plan until you say
what to import.

## Settings

The gear at the right end of the top bar.

![Backups beside Settings: Back up now, two backups with Restore, and the terminal command for when the page won't open](../images/crew/backups.png)

**Backups** are crew's records and its binaries, never your checkouts. crew takes one on its own
before the 8.0 migration, and **Back up now** takes one whenever you like. **Restore…** says what it
would do and asks first; then crew's server and its dev servers stop, the backup's records and that
crew go back, and the page reconnects on the old version. `crew ls backups` and `crew restore <id>`
do the same from a terminal.

**Updates** says when a newer crew is out. **Update** installs it, and crew's server keeps running
the old one until you press **Restart crew's server**. Machines you've added are updated from the
main after, once per version, and never downgraded.

**Addresses and proxy** holds this machine's addresses and crew's proxy. By default everything is on
`localhost`. With them set, other devices on your network reach crew's page by name, a phone
included. [From anywhere](4-from-anywhere.md) goes through it.

**Disk** is where removed things go. **Trash** is removed checkouts waiting to be deleted, because a
checkout with a full build in it can be huge; crew empties it in the background and **Empty now…**
does it now. **Left behind** is what crew can clear on its own: old failed checks, logs of removed
workstreams, stale locks. crew sweeps those at most hourly, and **Clean up…** runs it now. Both say
what they'll remove before they do.

![Disk beside Settings: Trash with 2.1 GB and Empty now, Left behind with 3 things and Clean up](../images/crew/disk.png)

## When you don't know where to click

Ask Setup. It's one conversation, for every machine, and it remembers what you did before: "what's
running?", "why does store-api's install fail?", "check Build box". From any other card, "ask Setup
to…" gets there without leaving where you are.

Everything in this tutorial is also a crew command, for scripts and agents:
[the command reference](../commands.md) has them all.
