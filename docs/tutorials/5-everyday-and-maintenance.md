# Everyday work and keeping things tidy

By now you have a couple of workstreams and probably Voice OS. This is the rest of what
I do day to day in Set up, one short section each. It's the `store` project from
[tutorial 1](1-install-and-first-worktree.md) again, with `store/main` and `store/wrk1`.
[Set up](../guides/setup.md) describes every page in full.

## Workstreams

A new workstream is one line of work: the repos it needs, each on its own branch and ports.
**New workstream** on the board, **+ new** under a project, or **New like this** on a workstream's
page opens the form. **Start from** is the repos you tick, another workstream of the project
(**Like main**: the same repos and values, new branches), or a folder with no repos. It doesn't
have to hold every repo: a fix that only touches the API can be a workstream with just store-api.
**Pull the bases first** fast-forwards each repo's base branch before branching, and it never
touches a branch you have checked out. **Create workstream** takes me to the new workstream's page,
where the Dev servers card follows each repo through checkout, install and its servers coming up.

The workstream's page lists its repos. **Add a repo to this workstream…** under them adds one,
with its install and servers tried, and **Remove** beside a repo takes it out of this workstream
only. The other workstreams of the project keep theirs.

Once I know what a workstream is for, I give it a name that says so. **Rename** moves its checkouts
and renames crew's branches, so `crew/store/wrk2/store-api` becomes
`crew/store/search-fix/store-api`. Its ports, its values, its tasks and any recorded failure go
with it. It's refused while the workstream's servers run or setup is busy with it, so press **Stop**
first. A branch you already pushed keeps its old name on the remote, and an editor or shell you had
open on the old folder still points there.

**Remove** on the workstream's page doesn't remove anything straight away. It first shows what each
checkout would lose: uncommitted files, commits that aren't on the base branch, and its size on
disk. Confirming stops its servers, closes its tasks, moves the checkouts to crew's trash (deleted
in the background, see [Settings](#settings)) and deletes crew's branches. Commits that weren't on
the base stay in git's reflog if you need them back. Removing a project's last workstream removes
the project too, and the confirm says so.

![Remove store/wrk1?: store-front with 3 uncommitted files, 2 commits not on the base and 524 MB, store-api with 1 commit not on the base and 210 MB](../images/tutorials/remove-worktree.png)

## A value for one workstream

The Environment on a repo's form computes a value for every workstream. Sometimes one workstream
needs something else: a copy that should talk to a shared staging API, or a test key only one copy
needs. That's the **Environment** card on the workstream's page. I type `VITE_API_URL=https://staging.example.com`,
pick **store-front** instead of **every project** in the menu beside it, and press **Set value**.

The line then says what it replaces, like "instead of store-front's
value: store-api api's URL". A value set here wins over the repo's own Environment, including
lines for one server. **What each server gets** shows the final set, and **×** on the line takes it
away. Servers read the new value on their next start, so press **Restart** after.

![store/wrk1's Environment card: VITE_API_URL set for this worktree, store-front only, above What each server gets](../images/tutorials/worktree-value.png)

## A binding for one server

A line in a repo's Environment reaches every server of that repo. **For** picks one server
instead, which is how a monorepo's web app and its worker get different values. On store-api's
**Edit setup** I add `STORE_URL` from **store-front's URL** with **For** set to **worker only**.
The preview under it shows what the worker would get in each workstream, marked "worker only":

![store-api's Edit setup form: env command scripts/get-env.sh, dev servers api and worker, the Environment with CORS_ORIGIN from store-front's URL, and the Variable, Value comes from and For controls under it, For on every server](../images/tutorials/project-form.png)

On the worker, that line wins over a repo-wide line of the same variable. Saved, it shows as
"worker only" in the list, and **What each server gets** on a workstream's page shows it under the
worker. [How crew works](../concepts.md#bindings) has the precedence spelled out.

## Checking a repo from nothing

When I change a repo's install, env command or servers, I want to know that a clean checkout
still comes up, without touching any workstream I work in. **Check** on the repo's page (or on
its row in the board's **Repos** tab) does exactly that: a scratch checkout of its own, the
install, the env command, and every dev server has to answer. **Save and check** on the form runs
the same check after saving.

![store-api's page, not checked yet: Edit setup, Ask Claude and Check at the top right, and what crew recorded about it underneath](../images/setup/project.png)

The check page follows it step by step. A pass is a green line on the repo and the scratch
checkout is cleared away. A failure stays on the repo's page with the step it stopped at and
the end of its log, with **Fix with Claude**, **Edit setup**, **Check again** and **Full log** under
it, and shows up in the board's problems strip until it passes.

## Moving to another machine

Settings has **Export…** and **Import…**. Export is its own page: I tick projects and the
repos their workstreams hold come along, and the page says what goes with the file (repos by git
remote, their install and env commands, dev servers and bindings, and each project's workstreams
with their repos) and what stays (checkouts, ports, the values set per workstream and `.env`
files). **Save crew-export.json** downloads it.

![Export to another machine: the store workspace ticked with store-front and store-api under it by remote, Goes with it and Stays on This Mac side by side, and Save crew-export.json](../images/setup/export.png)

On the other machine, **Import…** (or **Import** on the very first run) takes the file. Drop it
or **Choose a file**:

![Import from another machine: the File, Choose and Getting it ready steps, and a box saying Drop crew-export.json here with Choose a file](../images/setup/import.png)

Then it shows the plan with every choice up front, before it does anything. **Will be done** is the
clones. **Needs a choice** is anything crew can't decide alone, like a repo with no remote
(**Point at a folder** or **Skip**) or a name already taken by a different repo here
(**Import as store-api-2**, **Replace mine** or **Skip**). **Already here** is folded away. Each
project is made with its workstreams; an export from crew 7.x brings each workspace in as a project
with one workstream, `main`. **Import** stays off until every choice is made, then
runs it all and ends on **Open Voice OS** or **Go to the board**.

![The import plan: store-api to clone, store-front already here, the store workspace to make, and Import 2 items](../images/tutorials/import-plan.png)

## Settings

Settings is in the machine picker's menu at the top left.

![Settings on This Mac: crew v6.10.0 up to date; This machine with Server IP 192.168.1.20, SSH host dev-mac, an empty Proxy domain, HTTP port 80 and HTTPS 443, proxy answering, Save and Trust on other devices; Disk with Trash (3 removed checkouts, 2.1 GB) and Empty now, Left behind and Clean up; Move to another machine with Export… and Import…; crew's log](../images/setup/settings.png)

**Backups** come first: crew's records and its binaries, never your checkouts. crew takes one on
its own before the 8.0 migration, and **Back up now** takes one whenever you like. **Restore…** on a
backup says what it would do and asks first; then crew's server and its dev servers stop, the
backup's records and that crew and Voice OS go back, and the page reconnects on the old version.
`crew ls backups` and `crew restore <id>` do the same from a terminal.

When a newer crew is out, the top row says so with **Update**. crew's server keeps running the old
version until you restart it. Machines you've added are updated from the main after: when a remote
runs an older crew than the main, the main updates it, once per version, and never downgrades one.

**This machine** holds its addresses and crew's proxy. By default everything is on
`localhost`. With a **Server IP** and a **Proxy domain** set, other devices on your network reach
crew's page through the proxy by name, a phone included, and the line under the fields says whether
the proxy answers. **Trust on other devices** shows how to trust crew's certificate on a Mac, iPhone or
Android, once per device, which the phone needs for the microphone in Voice OS.
[Other devices](../concepts.md#other-devices) explains why.

**Disk** is where removed things go. **Trash** is removed checkouts waiting to be deleted, because a
checkout with a full build in it can be huge; crew empties it in the background and **Empty now**
does it now. **Left behind** is what crew can clear on its own: old failed checks, logs of removed
workstreams, stale locks. crew sweeps those at most hourly, and **Clean up** runs it now. Both say what
they'll remove before they do.

## When you don't know where to click

Setup with Claude is the box at the top of the board, and **Open** shows the whole conversation.
It's a Claude Code session in your home folder that drives crew for you, so I ask it anything I'd
otherwise hunt for in the forms: "add the signals repo to crew and give it a workstream", "why does
store-api's install fail?", "check this machine".

![Setup with Claude adding store-front and store-api: each crew command it ran, a green "recorded" line under the ones that recorded something, and its answer that store/main is set up](../images/setup/chat.png)

Each step it takes shows up as it goes, and every change it actually recorded gets a green
**✓ recorded** line, taken from what crew did and not from what Claude says about it. Type **@** in
the box to name one of this machine's workstreams or repos. **Fix with Claude** and **Ask Claude**
anywhere in Set up start here, with the failure or the form already said.

Everything in this tutorial is also a crew command, for scripts and agents:
[the command reference](../commands.md) has them all.
