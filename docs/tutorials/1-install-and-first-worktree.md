# Install and your first workstream

This takes you from nothing to the same store running twice on one machine, as two workstreams,
each on its own branches, its own ports and its own `.env`. I use two repos throughout: `store-front`, a React app
on Vite, and `store-api`, a FastAPI service with a background worker. Your own repos work the same
way.

Apart from installing crew and opening its page, all of it happens in the browser, mostly by asking
for it.

## Before you start

crew runs on macOS and Linux. It needs git, because every repo and every workstream is a git
checkout, and tmux, because dev servers and setup run in tmux sessions. Claude Code is what each
workstream's main session runs, and what Setup, the session that sets things up, runs too.

If your repos use mise, it has to be activated in your shell. That one bit me, so it gets its
own paragraph. crew runs a checkout's install through mise, so the install always finds the right
node or python. Dev servers run in your normal login shell though, and if mise isn't activated
there, `npm run dev` or `uv run` simply isn't on the PATH. The server dies with
`command not found` (you'll see exactly that [further down](#when-something-fails)). This is the
one thing the page can't do for you, so add it to your shell once:

```bash
echo 'eval "$(mise activate zsh)"' >> ~/.zshrc   # or bash, fish
```

## Install crew

```bash
curl -fsSL https://raw.githubusercontent.com/FurlanLuka/crew/main/install.sh | sh
```

## Open the page

```bash
crew
```

That starts crew's server if it isn't running and opens its page in the browser. Over SSH it
prints the link instead. The first time, a row over the page takes you through your first project. It
starts by checking that Claude Code is installed and signed in (and shows the command when it isn't),
with the voice keys under it. I have none yet, so I press **Skip, I'll type**. They can go in later.

![The first run, Get ready: Claude Code is installed and signed in, and Soniox, Jev and Anthropic are not set](../images/crew/first-run.png)

The page is **Chat**, and the next step opens **Setup**. That's a Claude Code session in my home folder
that knows crew and runs it for me. It offers a sentence to start with:

![Setup on a new Mac, with "Find the repos on this Mac and help me set up the first one" as the first thing to say](../images/crew/first-repo.png)

## Add the repos

Pressing that sets up one repo, which is the quickest start. I want two that work together, so I
tell Setup which ones, with their links:

> Add git@github.com:FurlanLuka/store-front.git and git@github.com:FurlanLuka/store-api.git, work
> out how they run, and make store/main with both.

Without the links, the sentence it offers makes it look for checkouts in your usual code
folders and ask which ones. Each repo is cloned fresh from its remote into crew's own folder,
`~/.crew/projects/<name>`, and the checkout you already work in is never touched. That matters
later: crew's workstreams branch from its own clone.

Setup reads each repo, asks what it can't know, and records the rest with crew commands. Every one
that recorded something gets a green **✓ recorded** line:

![Setup after adding store-front and store-api: the crew commands it ran, each with a recorded line, and its answer that the store is running](../images/crew/crew.png)

What it recorded is worth understanding, because it's what every later copy is made from. You can
see it under Settings → **Repos**, where **Open** shows a repo's card:

![store-api beside the Repos page: its remote, install, env command, api and worker servers, CORS_ORIGIN from store-front's URL, and the workstreams it is in](../images/crew/repo.png)

### The install

crew works out how to install a new checkout from its lockfiles. It found a `mise.toml` and a
`package-lock.json` in store-front, so that's `mise install` then `npm ci`, and for store-api it
reads `uv.lock` and runs `uv sync`. The lockfiles it knows are `uv.lock`, `pnpm-lock.yaml`,
`yarn.lock`, `bun.lock` and `package-lock.json`. When that isn't enough, tell Setup the command.

store-api reads its secrets from `.env`. At work that file would come out of a vault or sops; in
this repo `scripts/get-env.sh` writes it, standing in for that. Setup recorded it as the **env
command**, which runs in every new checkout right after the install. It has to write files and never
print values, because its output goes into the install log.

### Dev servers

A dev server is a name, a command, the folder it runs in and a port. The one rule crew has for your
code is that the command listens on `$PORT`. crew gives every server in every workstream its own
port and runs the command with `PORT` set to it, so two copies never fight over 5173. The port
recorded is only a reference.

For store-front that's `web`, `npm run dev`, port 5173. Its `vite.config.ts` reads the port from
`process.env.PORT`, so plain `npm run dev` is enough. Yours might need `-p $PORT` on the command.

store-api has two. `api` is `uv run uvicorn app.main:app --reload --port $PORT` on 8000. `worker` is
`uv run python -m app.worker`, a process that pulls jobs and never listens on anything, so it has no
port. It gets no `PORT` and no URL, and when crew checks it, staying alive is the whole test.

### The environment

The front needs the API's URL, and that URL is different in every workstream. So what's recorded is
how to compute it, once, on the repo that needs the value: store-front's `VITE_API_URL` comes from
store-api's URL, and store-api's `CORS_ORIGIN` from store-front's. When the servers start, that
becomes `http://localhost:<the port api got in that workstream>`.
[How crew works](../concepts.md#bindings) has everything a value can point at.

### Prove it

**Check it still installs** on a repo's card checks it from nothing: a clean scratch checkout, the
install, the env command, and every dev server has to come up. It touches none of your workstreams.
Setup runs the same check before it calls a repo set up.

## The workstream

A workstream is one line of work: the repos it needs, its own checkout of each, and one main
session. It sits under a project, which is only a name to group workstreams by. I asked for
`store/main`, so the project is `store` and the workstream `main`.

For each repo crew makes a git worktree on its own branch (`crew/store/main/store-front`), copies
the `.env` in and runs the install. Each repo gets its own runner in the background, so the slowest
one sets the pace. While that happens **Checks** opens beside the chat by itself: each repo and
whether it installs and runs from a fresh copy, then the workstream's install and its servers:

![Setup with Checks beside it while the workstream installs](../images/crew/installing.png)

## Run it

With the servers up and Setup finished, the row offers **Open store/main**. That ends the first run in its own session,
where I can talk to Claude about the two repos. **Setup** is first in the sidebar at the left when I need it again.

Setup started its servers once the install was done. To see them without asking, or to stop and start
them yourself, Settings → **Workstreams** lists every workstream, and **Open** shows `store/main`
beside the list:

![store/main beside the Workstreams page: Running, 3 of 3 listening with Stop and Restart; web on localhost:54010, api on localhost:54012, the worker running](../images/crew/workstream.png)

The top line says what's going on. Each server shows its command, and the two that listen show their
URL. The worker has no URL, only the word that it is running. Open **Environment** for what each
server gets: every variable and where it comes from. Click a server and its log opens and
follows it. Logs start fresh on every start.

![The same card with api's log open, following Uvicorn starting on its port and requests like GET /products?q=mug](../images/crew/workstream-logs.png)

## A second workstream

This is the point of all of it: a second copy of the store, on its own branches, running at the same
time. "Make a workstream like store/main called wrk1 and start it" does it. So does **New
workstream** on the page: tick the repos and give it a name.

![New workstream beside the list: Machine, store-front and store-api ticked, the name search, and the project store](../images/crew/new-workstream.png)

A workstream doesn't have to hold every repo: one that only touches the API can hold just
store-api. crew fast-forwards each repo's base branch before branching, and never touches a branch
you have checked out.

Both copies now run side by side, each on ports of its own. Each one talks to its own API, because
`VITE_API_URL` resolved against that workstream's ports. A workstream keeps its ports, so a restart
lands on the same ones. Now one Claude can fix search in `wrk1` while `main` stays as it was.

## When something fails

Making a workstream never stops halfway. A step that fails is recorded on the workstream with its
evidence, and the other repos carry on. My first try was before mise was active in my shell. The
install worked, because it ran through mise, but `web` died: its card showed it in red and opened
its log by itself, ending in `zsh: command not found: npm`.

![store/wrk1's card: web died in red with its log open on zsh: command not found: npm, and Ask Setup to fix it, Stop and Restart](../images/crew/server-died.png)

There are two ways out. **Ask Setup to fix it** hands Setup the failure, and the card stays beside the
chat so I can watch the servers stop, restart and answer while it works. Or I fix it myself (here,
the shell line [above](#before-you-start)) and press **Verify**, which tries each server from scratch
and clears the failure once every one answers. Verify is there while the servers are stopped, so press
**Stop** first if some run. A failed install shows **Install again** instead, and a server that only
died later needs no more than **Restart**.

## Next

[Tutorial 2](2-chat.md) works with these workstreams' own sessions and fixes the search bug by
writing to them. [Setup and settings](../guides/setup.md) has every page in detail, and
[how crew works](../concepts.md) the model underneath. Everything here is also a crew command,
listed in [the command reference](../commands.md).
