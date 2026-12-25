![Crew: your coding agents on one page, a session on another machine with its work stream, dev servers and the sessions elsewhere that need you](docs/images/social-preview.png)

[![Latest release](https://img.shields.io/github/v/release/FurlanLuka/crew?label=release)](https://github.com/FurlanLuka/crew/releases/latest)
[![Platforms: macOS and Linux](https://img.shields.io/badge/platforms-macOS%20%7C%20Linux-lightgrey)](#what-you-need-and-where-your-data-goes)
[![Tests](https://github.com/FurlanLuka/crew/actions/workflows/test.yml/badge.svg)](https://github.com/FurlanLuka/crew/actions/workflows/test.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**All your coding agents on one page, on every machine you own.** Running a few Claudes at once is
great until you become the bottleneck, clicking through terminals to see who's stuck. crew puts them
on one page, and it doesn't care where the work runs: your laptop, a big VM, the box under your
desk.

crew is two things that ship together. **crew's page** holds one Claude Code session per piece of
work, on this machine or any other you can SSH into. In **Chat** you type to them, or dictate into
the box. In **Voice OS** you talk to them, or click: say "show the dev servers" or "allow" and it
happens. Clicking and typing need no key, dictation needs one and talking three, all your own.
**crew** is the command line underneath that gives each of those sessions its own copy of your
stack, with its dev servers running.

[Try it](#try-it) · [Every machine](#every-machine-one-page) · [What it's like](#what-its-like-to-use) ·
[Where it stands](#where-it-stands) · [Guides](#learn-more) · [Releases](https://github.com/FurlanLuka/crew/releases) · [Website](https://getcrew.sh)

## Try it

```bash
curl -fsSL https://raw.githubusercontent.com/FurlanLuka/crew/main/install.sh | sh
crew
```

That's it. `crew` starts its server and opens a page in your browser (over SSH it prints the link
instead). The first time, you import from another machine, skip to set things up yourself, or go
step by step: it finds the git repos you already have, you tick the ones you work on, name the
workstream they go in, and it makes its own checkout of each of them while you watch.
Then you open Chat and write to your first session.

![The first run's repos step: store-front and store-api found as git checkouts on this Mac, both ticked, each cloned from its git@github.com remote](docs/images/setup/first-run.png)

## Every machine, one page

Your laptop is the cockpit; the work runs wherever it's fastest. Install crew on a VM or a second
computer, run `crew server remote` there, and add its SSH host in Set up. Its sessions show up next
to yours on the same page, with the machine's name on them.
The builds, the dev servers and the Claude sessions stay over there. There are no ports to open: it
rides the SSH you already use.

Close the laptop or lose the Wi-Fi and the sessions over there keep working. What you send waits and
goes when the link is back. Update the main and it brings
its remotes along, logs from every machine come back in one query, and any machine can post to your
Discord.

![Home: store/wrk1 asking about the order emails first with Answer, store/main running on This Mac and on Build box, store/wrk2 waiting while Lab box is out of reach, and a card for each machine](docs/images/voice-os/active.png)

[Other machines](docs/guides/chat.md#other-machines) has the details, and
[the remote machine tutorial](docs/tutorials/3-remote-machine.md) sets one up from nothing. When you want to
move your whole setup somewhere new, **Export** saves it to a file and **Import** on the other
machine walks you through bringing it in.

## What it's like to use

Every piece of work is a workstream, with its own copy of your stack and its own Claude Code
session, the main session. The one on your screen is the one you're writing to, so "revert that" or
"run the migrations" just goes there, word for word, with nothing in between guessing what you meant.
Ask a working session something with "by the way" and a throwaway copy of it answers beside the
work.

The sessions mostly get on with it. When one needs you (a permission, a plan to approve, a question
with options) its tab turns red and the question docks above the box, with the answers as buttons.

When a job can run beside it, the main session hands it out as a task: another Claude in a scratch
copy of the same repos, which reports done, hands its work back when you ask, and is closed when it's done. A prompt you run
often can be saved as a tool.

Home shows what's running and what waits on you, and **New** starts anything: a workstream, or a
plain Claude conversation in any folder when the work isn't in a repo at all. Away from the desk
the page works on your phone as an app, and sessions can post screenshots and summaries to your
Discord when you ask them.

The [Chat guide](docs/guides/chat.md) has the full walkthrough, the [Voice OS guide](docs/guides/voice-os.md)
covers speaking to the same sessions, and the [commands page](docs/guides/voice-os-commands.md) lists
Chat's own `/` commands and what Voice OS understands.

## Setting things up

All the configuration lives on crew's page under **Set up**: repos, their dev servers, how they
point at each other, workstreams and machines. Every form shows the exact command it will
run, and there's a Claude on every machine you can just ask instead:

> "Add the store api and store app repos from ~/code with their dev servers, wire the store app's
> API URL to the store API, and make a store workstream with both."

It does the whole thing, checks every server actually starts, and shows a line for each command it
recorded. [The Set up guide](docs/guides/setup.md) goes through every page.

## How it works underneath

A **workstream** is one line of work: the repos it touches, each as a git worktree on its own
branch, dev servers on ports that stay the same for that workstream, and env vars that point the
services at each other instead of at whatever happens to be running on `:3000`. A **project** is
only the name workstreams are grouped under, and two workstreams of one project can hold different
repos.

```
~/.crew/workspaces/store-front/
  main/      store-api  store-app  checkout-api   ← ports 54480…
  payments/  store-api  checkout-api               ← ports 54494…, its own branches
```

When crew makes a workstream it proves it works before you touch it: checkout, install, servers up.
When something breaks, the failure is recorded with its evidence instead of scrolling past in a
terminal you closed, and the Claude in that workstream knows how to read it. If you'd rather type,
everything the page and the Claudes do is a plain command that prints rows or `--json`:

```bash
crew add repo store-api git@github.com:example/store-api.git
crew add repo store-app git@github.com:example/store-app.git
crew dev add store-api --name=store-api --port=3000 --cmd="npm run dev"
crew dev add store-app --name=store-app --port=3001 --cmd="npm run dev"
crew add binding store-app --scan --apply             # which env vars point at store-api
crew add workstream store-front/main store-api store-app   # checkout, install, servers checked
crew add workstream store-front/payments store-api         # another line of work, its own copy
crew dev start store-front/payments                        # its servers, on its own ports
```

Claude Code also gets a plugin with a reference skill, a `crew` agent and guided setup:
`/plugin marketplace add FurlanLuka/crew`, then `/plugin install crew@crew`.

## Where it stands

I build crew with crew, every day. A lot of this repo's pull requests, including the one with this
README, came from sessions I was working with on crew's page. It's young and it moves fast, with new
releases often, so expect things to change and tell me when they break.

What it does today is what you see above, on macOS and Linux, with Claude Code as the agent. The
command line works with any agent that has a shell, but crew's page drives Claude Code sessions
only. Every change goes through around 3,000 unit tests, 200 browser tests against the real page, and
crew's own Go tests before it merges, and the [release notes](https://github.com/FurlanLuka/crew/releases)
say what changed and why. If something's missing for the way you work, [open an issue](https://github.com/FurlanLuka/crew/issues).

## What you need, and where your data goes

crew runs on macOS and Linux and needs git and tmux. If you're missing something, `crew doctor`
tells you and `crew doctor --install` installs it for you (Homebrew or `xcode-select` on a Mac,
apt-get, dnf or pacman on Linux). The server's Linux builds need glibc, so on Alpine and other musl
systems the command line works but the page doesn't. Every session runs on your own
[Claude Code](https://code.claude.com/docs) login, and `crew doctor --install` can set that up too.

Chat needs one API key, [Soniox](https://soniox.com)'s, for dictation, billed by audio time while you
dictate ([pricing](https://soniox.com/pricing)); everything else works without it. In Chat your voice
goes only to Soniox while you dictate, to become text, and the page makes no Anthropic calls of its
own. The sessions talk to Anthropic through Claude Code like they always do.

Voice OS works without any key: you click and type. Talking to it needs three: the same Soniox one, a
Jev one that picks what your words do, and an Anthropic one for Claude Haiku. While you talk to it, your voice goes to Soniox, and what
you say with what its cards show (session labels, task titles, branches) goes to all three, to match
your words to what is on screen. A finished turn whose session wrote no
line of its own goes to Anthropic to become news. Leave
the Jev and Anthropic keys unset and none of that happens.

The keys are kept on your machine, readable only by you, and so are your notes and the log. Nothing
keeps recordings of your voice.

## Learn more

The tutorials go in order, all with the same two repos, a React store front and a Python API:

1. [Install and your first workstream](docs/tutorials/1-install-and-first-worktree.md): from nothing to the store running twice, side by side
2. [Working in Chat](docs/tutorials/2-chat.md): writing to your sessions, answering them, fixing a bug
3. [A remote machine](docs/tutorials/3-remote-machine.md): a VM over SSH, its sessions next to yours
4. [From anywhere](docs/tutorials/4-from-anywhere.md): another computer, your phone, Discord
5. [Everyday work and keeping things tidy](docs/tutorials/5-everyday-and-maintenance.md)

And the references:

- [Set up](docs/guides/setup.md): the page for repos, workstreams and machines
- [Chat](docs/guides/chat.md): everything Chat does, in detail
- [Voice OS](docs/guides/voice-os.md): the tab you speak to, its keys and what it sends where
- [Chat and Voice OS commands](docs/guides/voice-os-commands.md): Chat's `/` commands, where each action is, and what Voice OS understands
- [How crew works](docs/concepts.md): repos, workstreams, tasks, bindings, checks, failures, other devices, moving machines
- [Commands](docs/commands.md): every command and its output
- [crew's server internals](voiceos/README.md): how it is built, keys, development
- [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Code of conduct](CODE_OF_CONDUCT.md)

`crew update` keeps crew and its server on the latest release (`crew update --check` only asks). A
running server keeps its version until `crew server restart`. Each update keeps the binaries it
replaces under `~/.crew/bin/previous/`.

**Updating to 8.0.** Worktrees are now workstreams, each with its own repos; workspaces are
projects, which only group them; the chats are folder workstreams of the `chat` project. Sessions
hand work out as tasks and keep prompts as tools, and they talk to each other only by ask and task;
the top bar's groups carry over. Before it changes anything, crew backs up its records and the
previous binaries (never your clones or checkouts). The migration runs when crew's server or a
remote's daemon starts, on `crew migrate --yes`, or on any command when no server is running; until
then 8.0 only reads and asks for `crew server restart`. To go back, `crew ls backups` lists the
backups and `crew restore [<id>] [--version=<v>]` puts the records and the old binaries back. The
[8.0 release notes](docs/releases/v8.0.0.md) have the rest.

**License:** [MIT](LICENSE).
