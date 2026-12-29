# Chat

Chat is crew's page: where you work with your sessions, and with Setup, the one that sets everything
up. Each crew workstream has a Claude Code
session of its own, and so has each of its tasks. You click, type, or talk to them: say "open all tasks"
or "allow", or press the button, and the same thing happens. It needs no key to click and type in;
talking to it takes three of your own.

It runs on your machine, next to crew. The sessions are ordinary Claude Code sessions on your own Claude
Code login, working in crew's workstreams. Repos, workstreams, machines and crew's own settings are cards
here too, described in [Setup and settings](setup.md). Bare `crew` starts crew's server and opens the
page.

Chat has one design, laid out by the size of the screen, so it is the same page on a computer, a tablet
and a phone. Its `/` commands and what you can say are listed in [Chat commands](chat-commands.md). New
to it? [Working in Chat](../tutorials/2-chat.md) walks through it step by step, after
[the first tutorial](../tutorials/1-install-and-first-worktree.md).

> Until 8.1 this page was called Voice OS, beside an older Chat that is gone. crew's server keeps the
> old name in its binary (`~/.crew/bin/voiceos`), its folder (`~/.crew/voiceos/`) and its proxy address.

![Chat on store/main on Build box: its stream serving product images from the CDN, with its web, api and worker dev servers beside it](../images/chat/hero.png)

## Contents

- [What you need](#what-you-need)
- [First run](#first-run)
- [Setup](#setup)
- [From two repos to a working feature](#from-two-repos-to-a-working-feature)
- [Home](#home)
- [The page](#the-page)
- [Sessions](#sessions)
- [Writing to sessions](#writing-to-sessions)
- [Questions, plans and permissions](#questions-plans-and-permissions)
- [Permission modes](#permission-modes)
- [Auto mode and approvals](#auto-mode-and-approvals)
- [Queued messages](#queued-messages)
- [Docs, images and sub-agents](#docs-images-and-sub-agents)
- [Attaching files](#attaching-files)
- [Sessions asking each other](#sessions-asking-each-other)
- [Tasks](#tasks)
- [The changelog](#the-changelog)
- [Tools](#tools)
- [Model and context](#model-and-context)
- [The / menu](#the--menu)
- [Dev servers](#dev-servers)
- [Settings](#settings)
- [Voice keys](#voice-keys)
- [Speaking and clicking](#speaking-and-clicking)
- [Talking to a session](#talking-to-a-session)
- [Confirmations](#confirmations)
- [Dictating a message](#dictating-a-message)
- [News](#news)
- [Debug notes](#debug-notes)
- [On a phone or tablet](#on-a-phone-or-tablet)
- [Other machines](#other-machines)
- [Running crew's server](#running-crews-server)
- [Where state lives](#where-state-lives)
- [Troubleshooting](#troubleshooting)
- [Privacy and cost](#privacy-and-cost)

## What you need

- **crew**, installed. Chat shows crew's workstreams and adds nothing of its own. With no
  workstream yet, [Setup](#setup) makes one for you (or type it out with
  [the first tutorial](../tutorials/1-install-and-first-worktree.md)).
- **tmux**, because crew's server runs in a tmux session that crew keeps alive.
- **Claude Code** (`claude` on your PATH), signed in. Every session is Claude Code on your login,
  on whatever plan you already have.
- **API keys** only if you want to dictate or talk ([Voice keys](#voice-keys)). Everything else works
  without them.
- A **browser**. crew's server works on macOS and Linux (x64 and arm64). The Linux builds need glibc, so
  musl distributions such as Alpine are not supported.

`crew doctor` shows what is missing, and `crew doctor --install` installs it.

## First run

```bash
crew
```

Bare `crew` starts crew's server if it is not running and opens the page in your browser (`open`
on macOS, `xdg-open` on Linux). With no terminal, over SSH or with `--no-open` it prints the link
instead. The first run:

1. Checks for tmux, and names it with its install command if it is missing. A missing `claude` is
   shown on the page.
2. Downloads crew's server for your platform (25–40 MB) from the crew release matching your crew
   version, into `~/.crew/bin/voiceos`.
3. Starts it, prints its sign-in links and opens the localhost one. It never asks for keys: the page
   does. `crew server start` is the terminal form, and it asks for a missing key at a terminal,
   hidden as you paste.

The output looks like this:

```
up	41873	http://localhost:41873/login?token=…	https://voice--os.192.168.1.20.nip.io/login?token=…
```

The columns are the state, the port, the localhost link and the link through crew's dev proxy. A
line under it says which one to open.

Open the **localhost** link on the machine running crew's server. The link signs that browser in by
setting a cookie. If you lose the cookie, or want to sign in from another browser, run
`crew` again: it reprints the links without restarting anything.

> **Microphone access.** Dictating and talking need the microphone, and browsers allow it only on `localhost`
> or over HTTPS. The localhost link always works on the machine itself. To use it on a phone or
> another computer, open the proxy link once crew's dev proxy serves HTTPS and that device trusts
> crew's certificate authority (`crew dev proxy trust` shows how, once per device), or use
> [Tailscale](#add-your-phone). Without it, everything but the microphone works.

A phone or tablet gets a link of its own that stays signed in: see
[On a phone or tablet](#on-a-phone-or-tablet).

**On a fresh crew**, a row over the page takes you through your first project: it checks Claude Code,
offers the voice keys, has [Setup](#setup) add your first repo with its checks beside it, and ends in that project's session once you open it.
[First run](setup.md#first-run) has each step, and **Skip setup** leaves it.
[The walkthrough](#from-two-repos-to-a-working-feature) goes from there to a working feature.

## Setup

**Setup** is a session that is always there, first in the list: a Claude Code session in your home
folder, with the crew CLI, that sets crew up when you ask. It reads a repo, works out its install and
dev servers, asks only what it can't know and records it with crew commands, each with a **✓
recorded** line under it. There is one, for every machine. It can't be closed or deactivated, and
**Ask Setup** on [Home](#home) opens it. While it sets something up, its **Checks** show beside
the chat. [Setup and settings](setup.md) covers it, and the pages for workstreams, repos and machines.

It runs in auto mode like every session, and shows you a permission card before anything destructive. crew moves a
removed checkout to its trash and empties it in the background, and deletes the workstream's `crew/…`
branches, so treat a removal as final.

A new workstream shows up on the page by itself within a few seconds, because crew's server rereads
crew's workstreams every 10 seconds. It starts inactive: activate it to work with its main session.

## From two repos to a working feature

This is the whole loop on two small repos: `store-api` serves products and `store-app` lists them
from `API_URL`. Each dev command must listen on the port crew hands it in `$PORT`
([Tutorial 1](../tutorials/1-install-and-first-worktree.md#dev-servers) says how).

1. **Set it up.** Ask Setup: "Add the store-api and store-app repos from ~/code, work out their dev
   servers, wire the store app's API URL to the store API, and make store-front/main with both." It
   reads each repo, records its dev server with `crew dev add` and the binding with `crew add
   binding`, and runs `crew check repo` until each passes.
2. **It reports back** in the chat, with a line for each crew command it recorded.
3. **Open it.** Press **Activate its session** on the workstream beside the chat. That starts its main
   session and shows it. (**Start a session** under the Sessions list does the same.)
4. **Start its servers.** Open **Dev servers** beside the session and press **Start**. Both come up on
   this workstream's own ports.
5. **Build something.** Type (or say) "Add a search box to the store app's product page that
   filters the products by name as you type. When it works, take a screenshot of the page and show
   it to me." The session writes the code, restarts the servers through crew and checks its work.
6. **See the result.** If its Claude Code has a browser tool (for example the Playwright MCP
   server), it tries the page in a browser and its screenshot shows in the session's stream, on
   whichever device you are using. Without one, it checks what it can from the shell and tells you
   what to look at.

## Home

Chat opens on **Home**, and closing the last card lands there. The crew mark at the top left opens **Sessions**, and **What you can do** at the end of that list, or "go home" with voice on, brings you back to Home. On the left is
what you can do, in four groups: start work, follow it, run your apps, set things up. Each row does
what it says when you click it, and with voice on, a row in quotes can be said as it is written.
**Everything you can say** has the rest. On the right is what needs you, what finished and what is at
work now; click one to open it. A session that ended its reply with a question counts as needing you. On a
phone it is one column, with what needs you first.

![Home: what you can do in four groups on the left, and on the right what needs you and what is at work](../images/chat/home.png)

## The page

One big card in the middle holds what you are working on: a session, a task, or a list (**Sessions**
or **All tasks**). Closing the last card lands on [Home](#home); a link to a session opens that
session, and a reload keeps what was on screen.

The **sidebar** at the left has Setup, then every active session, always in the same place: the order you
activated them in. The one you have open is highlighted where it is. Each session is two lines: its name with
its dot, then its state in its colour and the last thing it said, or what it waits on. Click one to open it.

Its tasks are listed under it, so one click opens a task from anywhere. Tasks you have not started are a small
count ("3 to start"): click it to see them. Handed-over and closed tasks are not there, and an inactive session's
tasks are in **All tasks**. After crew's server restarts, the sessions of a machine it cannot reach come back in
their place once it connects. **Sessions** and **All
tasks**, at the foot, open the full lists. In a narrow window the sidebar makes room for a card opened beside,
and the two buttons move to the top bar.

**A color for each session.** The **Color** button, at the top of a session, gives it one: a few that go well with the
page, any other with **Custom…** (then **Use this color**), or none. The sidebar row, the line beside its tasks and the top of its card
take a faint tint of it, so you can tell sessions apart without reading. It is the same on every device.

**Back** returns to what was in the middle before, and ⌘Z (when you are not typing) or a toast's **Undo** undoes
the last step instead; a change that cannot be undone, such as words sent or an answer given, says so.

Inside a session you see its stream, the tasks it opened as cards where it opened
them, and what it waits on (a permission, a plan, a question, a blocked call, queued words) above the
box, with the words that answer it. The box has the model, the mode, the context meter, a paperclip
for files and send. The session's own buttons, **Stop** among them, are at the top.

Beside the big card there is one side card at a time: **Dev servers** (each server's log and link,
Start, Restart, Stop, and Fix for one that died), the workstream's **Tasks**, **Tools**, its **Changelog**, **Agents** (what
ran beside this session: its sub-agents, with a count of those running, and other sessions asking it) and
**Needs you**. Esc closes it. The top bar counts what needs you; click it for the list. On a wide screen it
also shows your Claude usage, for the week and the last five hours; Settings shows it at every size.

When crew could not do something on one of your machines, a line under the top bar says so until you
press ✕.

![A session: store/main with its stream, a diff and the reply still being worked on](../images/chat/session.png)

A session at work shows it for the whole turn: a tool call still running has three soft dots and its clock,
"Thinking" with the time sits at the end of the stream while it thinks, and a reply arriving has its caret.
Blue is "your turn" everywhere, and red is for what failed. Each session opens its messages with a short
line that says where it stands, followed by the detail.

## Sessions

You activate the few sessions you are working with. Only an **active** session has a Claude running;
an inactive one has no process, keeps its conversation, and resumes it when you activate it.

![The Sessions list: store/main and store/wrk1 on This Mac, and store/main on Build box, each with Open](../images/chat/sessions.png)

**Sessions** lists Setup, then the active ones; **Show all** adds the inactive ones, by machine. **Open** on a row opens the session; the row itself opens
its details beside the list:

- **Name**: rename it, or clear the name to go back to crew's. The name shows everywhere on the page,
  and changes nothing in crew or git. Up to 60 characters, and no two sessions share one.
- **Active**: **Deactivate** stops its Claude, keeps the conversation and drops what still waited for it. It
  asks first while the session is working. **Activate** starts it again.
- **Remove**, for a plain session: takes it out of crew. Its folder stays.

A session whose Claude stopped by itself says what went wrong above its stream, with **Restart**, and is
listed under **Needs you**. Nothing you sent it is lost: the restart sends what waited.

**Start a session**, under the list, asks which machine first (when you have more than one), then
offers its inactive sessions to activate, or a new plain session in a folder you name. A machine that is
offline is listed with why. Repos and workstreams are made by
[Setup](#setup), or with the forms on their pages.

![Start a session beside the Sessions list: pick a machine first, This Mac or Build box](../images/chat/start-session.png)

**Plain sessions.** Not everything needs repos. A plain session is a Claude conversation in a folder, with
no crew instructions and no dev servers. crew keeps each as a folder workstream of the reserved `chat`
project, so it is `chat/<id>` (`crew ls workstreams chat` lists them; `crew chat add` and `crew chat rm`
do the same from a terminal). Ask Setup for a workstream from a folder to get
one under a project and name you pick, and that one does get crew's instructions.

The active set, names and colors are the page's own preferences, the same in every browser and kept across
restarts. They have no `crew` command. Setup isn't part of any of them: it always runs.

## Writing to sessions

What you type in a session's box goes to that session, word for word, as if you had typed it into
Claude Code. Nothing decides what typed words mean, and they never reach a session you are not
looking at. To write to another session, open it. What you *say* is matched to the page first: see
[Talking to a session](#talking-to-a-session).

A few things change what typed words do:

- **The session is working.** What you send waits in its queue (see
  [Queued messages](#queued-messages)). Start with **"by the way"** (or "btw") to ask aside instead:
  a short fork of its conversation answers beside the work, with every tool denied, and the answer
  shows as its own small grey bubble. A question the fork cannot answer beside the work is queued
  after it, and one that would change the work asks you first: **Stop and switch to this?**, with
  **Switch now** or **After this**. Asides are not saved and are gone after a restart. Words that
  carry files never go aside.
- **The session waits on you.** With a question, plan, permission, or a held `/clear` or `/compact` open,
  you answer it with its buttons, or by saying one. What you type stays in the box, so a "yes" meant for the
  session never approves something by accident; it goes once you have answered. A "by the way" question
  still goes, answered aside while it waits.
- **A task** runs when you write to it, though it is never active.

## Questions, plans and permissions

When a session asks you a question, shows a plan or asks for permission, the page docks it above the
text box as a raised card: a title that asks, what you are judging (the command, the plan, the
options), and the answers on the right, the main one last. The session is blue in the list and in the sidebar
until you answer, and the top bar counts what needs you. With voice on, each card says the words that
answer it.

![store/wrk1 asking where the worker should pick up the order emails, its options as rows above the text box](../images/chat/question.png)

A permission says what it wants to do ("Run a command?"), why when the session said, and the
command itself, with each program it runs picked out.

![store/main asking to run a database migration, with the command drawn to read and Deny and Allow](../images/chat/permission.png)

A permission has **Allow**, **Always allow …** (when Claude Code suggests a rule, naming what it would
remember, such as `bun test`), **Deny**, and **Deny and say why…**, which opens a field in the card
for your reason. "Always" hands Claude Code's suggestion back unchanged, so the rule is kept wherever
the suggestion names: for this session only, or in one of your Claude Code settings files, where it
lasts beyond this session. A plan scrolls in its card; **Read it all** makes it as tall as the card
allows, **Change the plan…** opens a field to send it back with your notes, and **Approve** stays in
view. A question lists its options as rows to click, and **Something else…** opens a field for your
own answer; a question that takes several answers lets you pick more than one, then **Send**. Its
**✕** declines it without answering: the session is told you declined, and carries on without your
answer.

`/clear` and `/compact` wait for a yes before they reach the session: **Clear** or **Compact**, or
**Keep it**.

Another session's request for a secret docks and is answered the same way. See
[Sessions asking each other](#sessions-asking-each-other).

## Permission modes

Each session has a permission mode, shown on a chip in its text box. Tap the chip and pick
one, or type `/mode plan` (or auto, ask, skip). The session switches at once and keeps the mode until
you change it, across restarts too, and its stream shows the change ("Mode: Plan").

- **Auto**, the default: Claude Code's classifier lets routine work run and blocks what looks risky
  (see below).
- **Plan**: the session plans and changes nothing. Approving its plan puts it back in the mode it had
  before Plan.
- **Ask**: every permission comes to you as a card, the way Claude Code asks in a terminal.
- **Skip**: Claude Code's skip-permissions mode. Everything runs, nothing is checked. Claude Code refuses
  Skip when it runs as root, so on such a machine the session stays in the mode it had, with a line saying
  why.

Questions and plans always come to you, in every mode. Setup stays in Auto, and asks
before anything destructive all the same.

## Auto mode and approvals

Sessions start in Claude Code's **auto** permission mode. Routine work runs without asking, and
Claude Code blocks a call it judges risky instead of running it. You do not approve every file
edit and command. Plans and questions are different: they always wait for you, in any mode.

Whether auto mode is available depends on your Claude Code account, model and settings. Chat
asks for it but does not check what Claude Code did with the request; any permission prompt
Claude Code raises comes to you like the others.

When auto mode blocks something, a card above the text box says what the session tried to run.

![store/wrk1 with "Auto mode blocked this" for make deploy-staging above the text box, and an "Allowed once" line for its git push in the stream](../images/chat/approval.png)

- **Allow once** lets that one call through. The session retries it, and the stream shows **✓
  Allowed once: …**. Only that call is allowed: auto mode is back for the next one, and any
  allowance still unused ends with the turn.
- **Leave it blocked** dismisses the card. The session carries on without it.

> **Trust.** Auto mode is Claude Code's own safety check, and your Claude Code settings (allow and
> deny rules, CLAUDE.md files, plugins) still apply, because sessions load your user, project and
> local settings. Chat never widens what a session may do on its own: "Allow once" lets one
> call through, and "Always" saves only the rule Claude Code itself suggested. A session's
> environment has `ANTHROPIC_API_KEY` and the Soniox key removed.

## Queued messages

A session works on one thing at a time. What you send while it is busy waits in its queue, listed above the
text box, each with **Send now** and **Take back**. Each message goes in order when the current work ends.

- **Send now** sends that message at once. It interrupts the current work and goes first, unless agents
  the session started are still running: then the words are folded into the running turn instead,
  read between its tool rounds.
- **Take back** removes it from the queue.

Questions you mark with "by the way" don't queue: they are answered aside (see
[Writing to sessions](#writing-to-sessions)).

## Docs, images and sub-agents

- A screenshot, chart or diagram that a session makes shows inline in its stream. crew's server stores
  the image and serves it itself, so it shows on your phone too. Click one to open it
  over the page; click again for its full size. Images are kept for 30 days.
- A `localhost` address a session links is a link only on the computer crew runs on. On another device it is
  plain text that says so.
- Docs and artifacts a session links (claude.ai artifacts, Google Docs, Sheets and Slides, Drive
  files, Notion pages) become cards in its stream. Click one to open it.
- A sub-agent is its "start a subagent" line in the session's stream, marked **· open**. Click it to open
  the sub-agent's transcript: its calls, results and text as they happen, and its last words as its report
  once it ends. The last ten sub-agents of each session are kept until crew's server restarts or the
  conversation is cleared.
- **Agents** at the top of a session counts its sub-agents running right now. Click it for the list, the
  running ones first, and one for its steps. Each session shows only its own.

## Attaching files

You can hand a session a screenshot, a log or any other file. On a session's page, paste it
(Cmd+V), drop it anywhere on the page, or click the paperclip beside the box. Each file becomes a chip above the box, a thumbnail for an image and
the name and size for anything else, and every tab you have open shows the same chips. The ✕ on a
chip takes it off. With no session on screen there is nothing to attach to, so the page says "Open
a session to attach files." and keeps nothing.

The files go with the next words you send that session. Pressing Enter with only files in the box
sends them on their own. A file still uploading when you press Enter holds the message until it is
in. A "by the way" question goes queued when it carries files, because the side answer has no tools
to open them.

Claude gets each file as a path on the machine the session runs on and opens it itself, so any file
type and size up to 20 MB works, and a session on another machine gets its own copy before your
words arrive. Up to 10 files wait on a session at a time. Chips you never sent are gone after a
restart, and the files themselves are kept for 30 days.

![Two files waiting above the box, cors-error.log and search-spec.pdf with their sizes](../images/chat/attachments.png)

## Sessions asking each other

Your sessions can reach each other, on the same machine or across machines, in two ways: they
**ask** a question, or they open a **task** for work. Each session has a tool for each, and one for
secrets, and they use them when the work needs another workstream. You can also just tell a session
to: "ask checkout which retry limit it used", "can you open a task on checkout to add the new field".
"checkout" means the session on the asking session's own machine first, and a name that still
matches two sessions comes back to the asking session as a list to pick from.

**Asking.** `ask_session` gets an answer without interrupting the other session. crew's server makes a
copy of that workstream's main session, and the copy answers from what the session knows. When it
has to look something up it can read and search files in that session's own folders and its Claude
memory, nothing else: it cannot run commands, change files or reach another workstream. Its search
is crew's own, so it works whatever search tools your Claude Code has. The asking session waits
for the answer, up to three minutes, and can get files back with it. The other session never
notices. If answering would mean running something (the tests, a server, a query), the copy says so
instead, and the asking session opens a task there or asks you.

**Opening a task.** `open_task` puts a task on a workstream: the asking session's own when it names
none, or the one you named. The task waits there as Not started until you start it. Nothing runs on
the other workstream by itself, and its main session isn't interrupted. When the task is closed,
what it did comes back to the session that opened it, as a done task in that session's workstream,
on whichever machine it is. A report like that starts nothing either. See
[Tasks](#tasks).

**Secrets.** Files that look like secrets (`.env`, keys, certificates, credentials) never go through
asks or tasks, and the copy never reads them. A session that needs one asks with `request_secret`,
naming an env variable (`STRIPE_KEY`) or a file in the other session's folders, and you are always
asked first: "Store front wants a copy of checkout's STRIPE_KEY. Allow?" The request docks above the
box on the asking session's screen, like a permission. Allow, and crew copies it straight from
one machine to the other into a temp file only you can read. The asking session gets the path and
copies or sources it from there; neither Claude, the page nor the log ever holds the value. The copy
is deleted when that session stops, and after a day at the latest.

**On the page.** The asking session keeps the whole exchange, because the answer is in its own
conversation. Each request is a card: who it went to, a pill for where it stands, the question, and
what came back. An ask shows **Waiting** with what the copy is doing right now ("search for
MAX_RETRIES") and a timer, then **Answered** with how long it took, the answer, the files it read
and **View steps**. A task request says which workstream it opened the task for. A secret shows a
lock and the name, then **Copied** with the private file it went to, never the value, or
**Refused**.

The asked session shows nothing of it: its conversation stays clean, since it never saw the ask.
**View steps** on the asking card shows the copy's steps:
every read and search, what it said along the way, and the answer that went back.

A session can make three requests to other sessions per turn, so two sessions never keep each other
going while you are away.

## Tasks

A **task** is a piece of a workstream's work with an agent of its own. It is numbered within the
workstream, so `store-front/main#7` is task 7 of store front main. The task's agent works in its
own scratch copy of the workstream's repos, made from the main checkout on a branch of its own. The
copy has no `.env`, no install and no ports: installs and dev servers stay with the main session, and
a task that needs one asks the main session or says so in its status. A workstream that is just a
folder has no copy to make, so its tasks work in the folder.

A task's agent edits only its own folder. crew's server refuses its Edit, Write and NotebookEdit on any
file that resolves outside the copy (symlinks and `..` followed), naming the folder it may write
in, and refuses the obvious shell writes into the main checkout: a `>` or `>>` into it, `cd` into
it, `git -C <checkout>` with a command that changes it. Like the refusal of installs, it keeps the
agent on its copy; it is not a wall a determined command can't get past.

**Ask or task.** Another session asks a question when it only needs to know something: the answer
comes back in a few minutes and nothing changes over there. It opens a task when something has to be
done in another workstream. That task waits on that workstream, Not started, until you start it;
when it is closed, its result comes back to the session that opened it (see
[Sessions asking each other](#sessions-asking-each-other)).

A task is Not started, Working, Waiting (on something outside), Needs you or Done. Its agent keeps that
status current, with one sentence on where it stands and a few lines such as a branch or a PR.

![The Tasks card beside store/main: one done, one working and one not started, each with Close, then New task and Show closed](../images/chat/tasks.png)

**Tasks** beside a session lists its workstream's open tasks; **All tasks** lists everyone's. Each row
opens the task and has **Close**, which asks first.

- **New task** takes a name, what it is about, and whether it starts with the main session's context
  (summarised). Adding one does not start it: open it and
  press **Start**, or write to it. By voice you say what it should do:
  your words become what it is about, and Claude Haiku writes a short name from them, which Chat reads back
  before it adds the task. With the main session's context, its
  first run starts from a copy of that conversation, compacted to what the task needs; the main session
  itself is never changed.
- **Details**, on a task's own screen, shows where it stands, its facts and runs, a limit it hit, what it
  is about, and its buttons, with **Stop** while it runs.
- **Show closed** lists those closed in the last 7 days, the newest 30. Open one for its details, or
  **Reopen** it: it waits there until you start it, and one that ran before goes on where it was
  (**Continue**). `crew task ls --all` lists the older ones.

A task's agent has three tools of its own besides the ones every session has: `set_status` for its status,
`ask_main` to ask its workstream's main session a question, and `hand_over`, which it calls only when you
ask it to. When the work is done there are two ways out:

- **Hand over** gives the main session what the task found and the branch it made, queued like any message.
  It arrives as information: the main session tells you what came back and merges only when you ask.
- **Close** ends the task: crew trashes its scratch copy and deletes its branch, unless the branch isn't
  merged yet. A task's work is never deleted. Removing a workstream closes its tasks first.

## The changelog

**Changelog** beside a main session is the history of that workstream, one entry per piece of work: a feature,
a fix, a decision, some research. crew keeps it while you work and you write nothing. What tasks do is in their
workstream's changelog too, so work that starts in a task and goes on in the main session stays one entry.

An entry is **In progress** while a session works on it, **Left unfinished** when it was put down (one
line in the list, **Show** opens it), and done once it is finished, with the day and how it ended (Merged, Released, Decided and so on). When you move a
session on to something else, crew closes what it was working on: it says **Wrapping up** until its last summary
is written. A side question does not close it, and is left out of the changelog.

Open an entry for:

- **What changed**: the steps, in order, with the commits and pull requests that came out of it. An entry of
  more than eight steps shows the last five; **Show all** brings the rest.
- **Everything recorded**: your words, what the session told you, commits, pull requests and sub-agents, as they
  came. Very long ones are cut at 8,000 characters.
- **Conversations**: each session and task it happened in. **Open in the conversation** goes to that moment. When
  the conversation no longer has it, the changelog still has the words.

Pick up something unfinished and it is the same entry again. **Close** one you won't go back to (in an open
entry it is **Close as unfinished**): it moves to the finished ones, shown as **Unfinished**. Go on with something finished and it is a new
entry that says which one it continues.

**Search** looks through this workstream. Widen it to **All of** the project, or to **Everywhere**: every project
on every machine crew reaches.

crew gets it wrong sometimes. You can add an entry, rename one, join two, split one at a step, remove a wrong link,
mark one as done, close it as unfinished or continue it. Each shows **Undo**. **Delete** asks first and can't be undone. What you set by
hand stays as you set it.

Sessions know the changelog too, so you can ask one "what did we decide about the retries?". From a
terminal it is `crew changelog ls`, `show` and `search`.

**Add earlier conversations**, at the end of the list, fills in what you did before the changelog began. It
takes the conversations Claude Code still has of the main session and its tasks, from the last 30 days or all of
them. Claude Sonnet reads them one after the other, the oldest first, and makes an entry of each piece of work it
finds. Many of them take a while and count toward your plan's limit; the list shows how far it is, with **Stop**.
Nothing is added twice, so you can ask again later: entries you deleted stay deleted, and only deleting the whole
changelog lets everything be added again. When some could not be read, the list says how many and **Try again**
offers them. Claude Code deletes its conversations after 30 days unless you set it otherwise, so "all of them" may
not reach far back. In a workstream that uses a repo's own checkout or a folder of yours, conversations you held there outside crew are
offered too. From a terminal it is `crew changelog backfill`.

Titles and summaries are written by Claude Sonnet on your Claude login, when the work changes or goes quiet
for 15 minutes. While that can't run, say at your usage limit or without Claude Code on that machine, the card says so and crew keeps recording. There
is no switch to turn the changelog off. Plain sessions and Setup have none. When a workstream is removed, its
changelog is kept and search still finds it. [Privacy and cost](#privacy-and-cost) says what is sent to Claude.

## Tools

**Tools** beside a session lists your saved prompts. **Run in the main session** sends the prompt to that
session, as if you had typed it, and activates the session if it was not; **Run as a task** starts a new
task with it. Each asks first. **Add a tool**, **Edit** and **Delete** change the list, which every
workstream shares. From a terminal it is `crew tool add`, `crew tool set` and `crew tool ls`.

## Model and context

A chip in the text box says which model the session runs on ("Opus 5.5 · 1M"),
as Claude Code reports it when the session starts, after a clear and after a switch. Tap it and pick
Opus, Sonnet or Haiku: it is the same switch `/model` makes, for the next turn, and the chip changes
once the session has taken it.

Beside it a meter says how full the session's context is ("41%" of the model's window). It turns amber as
Claude Code gets close to compacting on its own and red just before it does (hover it for the exact
numbers), and it updates after every turn, a compaction or a clear. Tap it for **Compact** (summarize the
conversation so far) or **Clear** (start a fresh one): either goes to the session as `/compact` or `/clear`,
so Chat asks you to confirm first, as it does when you type them.

## The / menu

Type `/` at the start of a session's box and a menu opens with that session's
commands: Claude Code's own that work here, your project and user commands, skills and plugin
commands, each with its description, then the page's own under **Chat**. Typing narrows it, the arrow keys move,
Enter or Tab picks, Esc closes. Picking one of Claude's fills it in so you can add what it should work
on (`/review the auth change`), and it goes to the session as words, as in Claude Code. The list
follows the session: a skill it discovers or a plugin you add shows up without a restart.

Chat's own commands run on the page instead of going to Claude: `/reload-plugins`,
`/reload-skills`, `/model`, `/mode`, `/stop`, `/debug`, `/update` and `/restart`.
[Chat commands](chat-commands.md#chats-own--commands) says what each does.

## Dev servers

Chat starts, stops and watches each workstream's dev servers through crew, on that workstream's
own ports. They belong to the main session: a task has none of its own. **Dev servers**
beside a session lists each server with its state and port and two small icons, its log and its page, with
**Start**, **Restart** and **Stop** under them. A repo without servers (a library, infra) is a whole repo.

The log opens in the same place, with a tab for each server. It follows new lines
every two seconds, marks error lines in red, and stays where you are when you scroll up. **Pause**
stops following, **Copy** takes the lines, and **Restart dev servers** restarts the workstream's
servers. Esc closes it.

Say "open the page" or "open web" and that server's page opens in a new tab. With none up, the dev
servers open instead. Browsers often block a tab
that no click asked for: Chat then shows a line with **Open** to tap. A `localhost` address only
works on the computer the server runs on, so on a phone, over Tailscale or for another machine's server
Chat says so instead.

![web's log beside store/main: running, with tabs for web, api and worker, Vite's output, and Pause, Copy and Restart dev servers](../images/chat/dev-logs.png)

A server that died has **Fix**: it
hands that workstream's main session the failure, with its log. Asking the session why they fail
("check the dev server logs") is work like any other: it reads them with `crew dev logs`.

## Settings

![Settings: workstreams, repos and machines, then phone and tablet, voice and what you can say under Chat, then updates and the rest under System](../images/chat/settings.png)

The gear at the right end of the top bar opens **Settings**; press it again to go back. Each row opens
its details beside the list:

- **Phone and tablet**: the code to scan, the devices signed in, Tailscale, and a phone's notifications
  ([below](#on-a-phone-or-tablet)).
- **Voice**: the three keys.
- **What you can say**: examples to try.

The others are crew's own: **Workstreams**, **Repos** and **Machines** at the top, and **Updates**,
**Backups**, **Addresses and proxy**, **Disk** and **Uninstall crew** under System.
[Setup and settings](setup.md) describes them.

## Voice keys

None is needed to click and type. Each adds something:

| Keys set | What you get |
| --- | --- |
| none | everything but voice |
| `soniox` | the mic in the box: [dictate a message](#dictating-a-message) |
| all three | [talk to it](#speaking-and-clicking), and hear the [news](#news) |

| Key | What it is for | Where it comes from |
| --- | --- | --- |
| `soniox` | hears you and speaks | [soniox.com](https://soniox.com) |
| `jev` | picks what your words do | your TypeSafe account |
| `anthropic` | fills in names and answers, and words the news, with Claude Haiku | [Anthropic Console](https://console.anthropic.com) |

Without them a line above the box offers to add them; dismiss it and this browser does not show it
again. Set them in Settings → Voice, or from a terminal:

```bash
pbpaste | crew server keys set soniox
pbpaste | crew server keys set jev
pbpaste | crew server keys set anthropic
```

`crew server keys` lists each, set or not set. Soniox's and Anthropic's keys are checked with their
service before they are saved; Jev's is saved as given, and Chat says so if Jev refuses it. A new key
needs no restart or reload. The keys stay with crew's server and never reach the page.

## Speaking and clicking

With all three keys set, voice turns on when Chat opens, so you can talk to it straight away. Turn it off
with the voice button left of the box and this browser remembers that until you turn it on again. A browser that won't open the mic without a tap (Safari on an
iPhone, or a permission you said no to) gets a line saying to tap the mic. Every button on screen is also
something you can say, and crew picks the action the button would run, so "dev servers", "show tasks", "open
the checkout task", "go back", "allow" or "approve the plan" do what clicking them does. You don't need
exact words: say it your way and it matches what is on screen. A line above the box shows your words as they
are heard, then what it heard and what it did, and crew's log keeps every turn:
`crew server logs --cat=os-turn` shows what was heard, what was picked and how sure it was, and what ran.
The words of a message, dictated or said straight to a session, never go in it, only their length.

The full list of what it understands, with examples, is in
[Chat commands](chat-commands.md#what-you-can-say).

## Talking to a session

With a session or a task in the big card and voice on, just talk to it. What you say that is not a
request for the page goes to the session word for word: "run the
cart tests", "why did you pick a queue", "yes, push it". It goes about two seconds after you stop
talking, so take a breath and carry on: it all arrives as one message. "Dev servers" or "go back" still do what
they always do. When it isn't clear which you meant, the words go to the session; Chat asks "did
you mean" only when it hesitates between two of its own requests.

- **It answers aloud.** The line a session opens each message with is said as soon as it is written, in
  full and without the session's name: "Checking the logs", then what it found, then its question. Just
  answer. Only that line is spoken; the rest of the message is on screen. If you open another card before
  a line is said, it comes as news instead.
- **It asks aloud too.** When it stops for a permission, a plan or a question, it says so: a
  question with its choices, a permission by its kind ("May I run a command?"). The command itself is
  only on screen, so look before you allow it. One you answer on screen first is not said. A secret
  another session wants is only on screen too, and only a click allows it.
- **There is no review.** The words go out as they were heard, and with voice on that includes
  anything said near the mic. To write a message first, say "dictation" (below).
- **To talk to someone else, say "stop listening".** Voice stays on, but nothing you say is shown, run
  or sent until you say "listen", on its own, or press the voice button. You still hear news, and how a
  session's turn ended, and typing and the
  mic in the box work. The microphone stays open to hear "listen", so Soniox still gets what is said and
  bills it; turn voice off to end that.
- **A pause ends a sentence.** Two thoughts with a real pause between them are two messages, sent in
  the order you said them. Use a dictation for a long one.
- **It keeps sending in a hidden browser tab.** While voice is on, the session in the big card hears
  you even when you look at something else, and its answers are said there too. Turn voice off when you
  don't want that: it is the only thing that silences both.
- **Not while it waits on you.** With a permission, a plan or a question open, nothing is sent this
  way: answer it first. A session you haven't activated takes a dictation only, and sending that
  activates it.
- **Words that couldn't go stay.** If the session doesn't take them, or Chat couldn't work out what
  they were, they are in its box to send again, and Chat says why.
- **A short "yes" or "no" within a minute of another session asking something** is not sent to the
  one on screen: Chat asks whether you meant the other one. "Yes" opens it, "no" sends your words
  here.
- **Undo skips messages.** "Undo that" takes back the last change to the screen; a message sent stays
  sent.

The voice watches the session with you. It knows its state, a task's summary, the last thing you told
it and the lines it said aloud lately, so "what is it doing?" and "what did it say?" are answered on
the spot. It reads only those lines, not the whole
conversation. Anything about the work itself ("why did you do it that way?") goes to the session.

## Confirmations

Things that are hard to take back ask first, whether you clicked or spoke: running a held command,
restarting or stopping the dev servers, adding a task by voice, closing a task (except "close task 4", below), running or deleting a tool,
removing a session and deactivating one that is working. A session you name ("rename signals to billing") asks on a card beside. Answer
with **Yes** or **No**, or say "yes" or "no".

"Close task 4" said on its own closes that task at once, with its session, its workstream's tasks or All tasks
on screen: the number is the yes. Chat says which one it closed.
There is no undo: its copy goes to the trash and an unmerged branch is kept. **Show closed** has it, to reopen. Said any other way ("close task 4 and 5", by its title), or
while the task is running, it asks first.

A few answers are clicks only. **Always allow** changes the rules for every later call, and copying a secret
hands a file to another session, so said aloud they are refused and Chat asks you to press the button.
Saving a key, making or revoking a phone's code and picking a session's color are clicks too.
Allow once, approve the plan and deny still work by voice. "Deny" alone denies with no reason; "deny, use
the staging database" sends your reason with it, word for word.

## Dictating a message

To write a message before it goes, press the mic, which needs only the Soniox key, or with voice on
say "dictation" (or "command dictation"). "Dictation" said on its own opens an empty box, and
"dictation, the build is green" opens it with "the build is green" already in it; the word itself
never lands in the message.

From then on everything you say goes into the box exactly as you said it, across pauses, until
"send", and nothing in it is read as a command: "show the dev servers" or "close everything" in the middle
of a message is part of the message. Nothing is said back. The words still being heard show under
the box, and you can type over what is there. A dictation holds up to 8,000 characters; past that,
what you type stays in the box with a line saying so (and is back there when the dictation ends), and
a sentence you say is left out with a toast.

Three phrases, each said on its own, finish it:

- **"send"** (or "send it") sends what is in the box.
- **"undo that"** takes back the last sentence.
- **"cancel"** (or "cancel it") drops the dictation and its text.

"Send" at the end of a sentence, after a real pause, sends too: "also check the DST switch … send"
adds the words and sends them in one go, and "… cancel" or "… undo that" at the end works the same
way. Said in one breath, or inside a sentence, it is just a word, so "send me the logs" and "send it
to the team" are text. Enter or the send button sends too, Escape or Cancel drops it. Press
the mic again to stop and keep the words in the box, to read over or change before you send. If the session refuses
the message (it waits on a permission, say), the text stays in the box for another try. Opening
another card, in the big card or beside it, ends the dictation and drops its text, with a toast saying
so.

Soniox works out which language you are speaking, and you can mix languages within a sentence.

## News

When a session finishes a turn worth hearing about, Chat shows it as a toast ("store-front asks:
push it now?") with **Open**, and says it aloud while voice is on. Most sessions write that line
themselves; when one didn't, Claude Haiku writes it on your `anthropic` key. It goes to the tab you
looked at last. Say "go there" within a minute and the session it was about opens; after that, the
words go to the session on screen. A tab you just closed counts for five more minutes, so the news is there if you come
back; after that nothing is written. The session you are talking to says its own lines instead, as it writes
them ([Talking to a session](#talking-to-a-session)).

## Debug notes

**Debug notes** are for when Chat itself gets something wrong: a stream that stopped updating,
an answer that went to the wrong card, a button that did nothing. Type `/debug` and what went wrong
in any box (`/debug the plan card stayed after I approved it`); the page says "Debug note saved".
A note can be as long as the box allows (20,000 characters). Each
note is saved with a snapshot of the moment (the sessions with their status and queue, and
what was waiting) to `~/.crew/voiceos/logs/debug-notes.jsonl`, next to the log.
Include them if you report a bug.

Read them from a terminal, or have an agent read them:

- `crew server debug-notes` lists the debug notes, numbered; `crew server debug-notes show 3` prints
  one whole, then the log around it (`--around=2m` for more).

Debug notes live on the main. On a remote these commands ask the main through the link.

## On a phone or tablet

It is the same page, laid out by the size of the screen. On a tablet, details open on the right as they do
on a computer. On a phone they slide up from the bottom, logs take the whole screen, the sidebar becomes a
strip of the active sessions above the card (without their tasks; not on Home or held sideways, where
**Sessions** and **All tasks** are in the top bar), and the phone's own back is **Back**. Make a computer's window
narrow and it does the same.

![A session on a phone: the strip of active sessions at the top, the stream with a diff, then the box with the model, the mode and the context under it](../images/chat/phone-session.png)

![A question on a phone, its options as rows above the box](../images/chat/phone-question.png)

![The Sessions list on a phone, each with Open](../images/chat/phone-sessions.png)

A phone stops the microphone when the app goes to the background or the screen locks. If voice was still on,
the microphone opens again when you come back. If it can't, a line says so: tap the mic.

### Add your phone

On the computer, open **Settings** (the gear at the top right) → **Phone and tablet** and press **New
code**. It shows a QR code and where the code leads: through crew's proxy on this
network, through Tailscale, or only this Mac, which a phone can't reach.

Scan the code with the phone's camera. The link carries a key of the phone's own, so it opens
signed in. crew keeps only a hash of that key, so the code is shown only until you leave the page,
and every **New code** adds another phone to the list. Each phone you add shows up below the code with
when it was added and last opened.

![Settings, Phone and tablet: a QR code reached through crew's proxy, New code and Trust crew's certificate, then the devices with Revoke and the Tailscale card](../images/chat/settings-your-phone.png)

Through crew's proxy, the phone has to trust crew's certificate first, or the page loads without the
microphone and notifications. **Trust crew's certificate…** says how, once per phone. The
proxy only works on the same network as this machine.

Tailscale is the way I recommend. Only your own devices reach Chat, it works away from home,
and the phone gets a real certificate with nothing to trust by hand. The **Tailscale**
card is a checklist: Tailscale running and signed in on this machine, HTTPS turned on for your tailnet,
then putting crew on it.
Install Tailscale on the phone too and sign in with the same account. Once crew is on Tailscale,
new codes lead there, and the card can take it off again.
Make a new code after switching, since a code made before still points at the proxy.

Codes, Tailscale and **Revoke** are on the computer only: a lost phone cannot make more.

### Save it to the home screen

Opened in the browser, the phone's link first shows how to save it. On an iPhone, tap **Share** in
Safari and choose **Add to Home Screen**. On Android, tap **Install**, or when there's no button
open the browser's menu and choose **Add to home screen**. **Keep using it in Safari** (or **in the
browser**) skips this.

![The iPhone install guide: Save crew to your home screen, tap Share in Safari, choose Add to Home Screen, and Keep using it in Safari](../images/chat/phone-install-iphone.png)

![The Android install guide: Save crew to your home screen, with an Install button and Keep using it in the browser](../images/chat/phone-install-android.png)

From then on, open it from the home screen.

### Notifications

Your phone can tell you when a session needs you, with crew closed and the phone locked. In the app on
your home screen, open **Settings** → **Phone and tablet** and press **Turn on**, or use the line on
Home. Each phone turns on its own.

What it takes:

- **A secure address.** Through Tailscale it works away from home with nothing to trust. Through crew's
  proxy the phone has to trust crew's certificate first, and a tap opens crew only on the same network.
- **On an iPhone or iPad**, iOS 16.4 or later and crew saved to the home screen.

You're told when a session:

- asks for a permission, an answer, or your word on its plan
- is asked by another session for a secret it holds
- ends its reply by asking you something
- had a call blocked and stopped there
- stopped with an error
- is a task that can't go on without you

It rings for what comes up after you turn it on; **Send a test** checks it now. **Also when a session
finishes** adds the replies to your messages that end with nothing to answer; it rings even if you read
that reply on the computer, unless you wrote back. Tapping the notification opens that session; when
several wait at once, one notification counts them and opens Home. If the session is gone by the time you
tap, crew opens anyway and says what became of it.

A notification says what the session wants, its question first, and under it what it was working on, in
the words the session wrote. For several sessions there's a line for each, or for the first three when
there are more than four. The command a session wants to run, anything it wrote as code, web addresses,
the name of a wanted secret and a plan beyond its title are left out. The rest can be read on a locked
phone: to hide it, set **Show Previews** to **When Unlocked** on an iPhone, or hide sensitive
notifications in Android's lock screen settings.

A notification goes out about five seconds after a session starts waiting, so one you answer at once
never rings. While crew is on a screen somewhere it waits a minute, and a phone that has crew open isn't
told about what it already shows. A hidden tab or a minimised window doesn't count as a screen. If this
computer or the phone's service is offline, it goes out once they are back, if the session still waits.
Dev servers never notify. What you answer at the computer stays on the phone until you next open crew there.

If you move from the proxy to Tailscale, make a new code, save the new app and revoke the old one. Until
you do, both can notify you.

If you said no when the phone asked, crew can't ask again. Settings → Phone and tablet says where to allow
it on that phone.

### Revoke a phone

Lost the phone, or done with it? Press **Revoke** next to it in Settings → Phone and tablet. Its link stops
working on its next request, even in the saved app, voice included, and its notifications stop
(one already on its way can still show). From a terminal it's
`crew server phones rm <id>`, with the ids from `crew server phones`.

## Other machines

One crew server can drive the sessions on other machines too, such as a VM or a second computer, over
SSH. You keep using the page on your own machine (the **main**). The other machine (a
**remote**) runs its sessions and nothing else: no page and no keys.
[The remote machine tutorial](../tutorials/3-remote-machine.md) sets one up from nothing.

1. **On the other machine:** install crew, then run `crew server remote`. It checks tmux and Claude
   Code, installs crew's server and starts it in the background. Sign in to Claude Code there once.
2. **Check SSH:** from your machine, `ssh <host>` must log in with no password prompt (your key or
   ssh-agent, and the host key accepted once). crew's server connects with `BatchMode=yes`, so it cannot
   answer a prompt. How the host is reached is up to you: the LAN, a VPN, or an alias in
   `~/.ssh/config`.
3. **On your machine:** `crew server machines add store-vm --name="Build box"`, or add it in
   Settings → **Machines**.

Its sessions are then in the same lists as this Mac's, with the machine's name on them, and **Start a
session** offers its workstreams. Rename a machine with `crew server machines rename store-vm "Build box"`; a
machine's id comes from its SSH host (`store-vm` here) and its name is what the page shows. Its dev
servers are its own, and their links are that machine's addresses.

When the link drops, the sessions there keep working. Settings → **Machines** and
**Start a session** say it is out of reach and why. What you send it waits and goes
when it is back.

Each time the link connects, the machine's sessions are matched to the active set: active ones
that are stopped start, and inactive ones still running are stopped. A deactivate you made while it
was out of reach lands then.

A change to your machines that could not be made (a host already connected, one ssh cannot reach,
or crew's reason when the list was not saved) shows as a line under the top bar until you dismiss
it.

A machine is either a main or a remote, never both: `crew server` refuses on a remote, and
`crew server remote` refuses on a main. Removing it in Settings → **Machines** (or `crew server machines rm <id>`)
stops driving a machine. Its sessions keep running there.

### Trying a branch on every machine

A remote only talks to a main on the same version, so a build from source can't meet your remotes
until it's released. `crew server dev push`, run in a crew checkout on any machine — the main or a
remote — builds that checkout's crew and its server for each kind of machine you have, then puts the
same build everywhere and restarts every machine, the one you pushed from last. It runs on its own,
so it keeps going while crew's server and your Claude session restart; `crew server dev status` shows each
machine's progress. If any copy fails, nothing is installed. `crew update` on a machine takes it back
to the release.

## Running crew's server

| Command | What it does |
| --- | --- |
| `crew` | Starts crew's server if it is not answering and opens the page, or prints the link with no browser. Safe to run any time. |
| `crew server` | Prints the server's status. |
| `crew server start` | Starts it if needed and prints the sign-in links; asks for a missing key at a terminal. |
| `crew server restart` | Stops and starts it. Use it after `crew update`; a key needs no restart. |
| `crew server stop` | Stops crew's server **and every Claude session it runs**. Their conversations resume the next time each session starts. |
| `crew server status` | Prints `up`, `up (not answering)` or `down`, with the port and both links. |
| `crew server logs [--since=…] [--level=…] [--machine=…]` | The log of every machine, filtered and merged by time (80 lines by default). See [Reading the log](#troubleshooting). |
| `crew server debug-notes [show <n>]` | Lists your debug notes, or prints one with the log around it. |
| `crew server keys` | Shows which keys are set and where (never their values): `soniox`, `jev` and `anthropic`. |
| `crew server keys set <soniox\|jev\|anthropic>` | Sets a key from stdin, for example `pbpaste \| crew server keys set soniox`. Only Soniox is asked for: it is what dictation needs. Talking to Chat takes `jev` and `anthropic` beside it; `crew server keys` lists both as optional. |
| `crew server machines [ls\|add\|rm\|rename]` | Manages the other machines. |
| `crew server remote [status\|stop]` | Makes this machine a remote, or reports or stops it. |
| `crew server phones [ls\|add\|rm]` | Lists your phones, makes a phone's link, or revokes one. Settings → Phone and tablet runs these. |
| `crew server tailscale [status\|serve\|off]` | Shows whether Tailscale is ready, puts crew on your tailnet, or takes it off. |

Add `--no-open` to `start` or `restart` to skip opening the browser. `--json` gives
machine-readable output. [Every crew command](../commands.md#crew-server) has the details.

**After a restart** open pages reconnect by themselves and stay on the session they showed; **Back** starts
afresh. Session streams are rebuilt from Claude Code's own transcripts. Active
sessions start again and resume their conversations, another machine's once its link is up; nothing
resumes mid-task, so they sit idle until you write to them. Inactive sessions stay stopped.

> A restart ends every running Claude session, even one that is in the middle of work. `crew kill`
> and `crew dev stop` without a workstream stop dev servers only: the server runs in its own
> tmux session (`crew-server`), which they leave alone.

**Updating.** `crew update` also updates crew's server to the matching version, but never restarts it,
because that would end your sessions. It says so when an update is waiting. Run
`crew server restart` when you are ready. A remote picks up the new version on its next connect,
at once; a session at work there is cut off and resumes on the new release. You don't have to update
a remote yourself: when one runs an older release than this machine, crew's server runs `crew update`
there over SSH and reconnects; the page shows a command
that machine's crew can't run yet as "Build box runs crew X — it updates from this Mac". A remote on a
*newer* release is never downgraded; you are told to update this machine instead.

**From 7.x to 8.0.** crew moves its records to the new words on its own the first time the server
starts on 8.0, with a backup first (`crew ls backups`, `crew restore` to go back). Worktrees are now
workstreams and workspaces are projects.

**If you had Discord set up.** crew no longer posts to Discord. Its settings and the bot's token stay on
the main until you remove them: `rm -f ~/.config/crew-voiceos/discord.key ~/.crew/voiceos/discord.json`
(the key is in `$VOICEOS_KEYS_DIR` if you set that),
and `rm -rf ~/.crew/discord-out` on any machine that posted. Then delete the bot, or reset its token, in
the [Discord Developer Portal](https://discord.com/developers/applications).

## Where state lives

| Path | What |
| --- | --- |
| `~/.config/crew-voiceos/soniox.key` | The Soniox key, readable by you only (0600), with `jev.key` and `anthropic.key` beside it. All optional. |
| `~/.crew/bin/voiceos` | crew's server, with a `.version` stamp beside it. |
| `~/.crew/voiceos/token` | The sign-in token (0600). Deleting it and restarting signs every browser out. |
| `~/.crew/voiceos/state.json` | The port and pid crew tracks, and each machine's last status. |
| `~/.crew/voiceos/sessions.json` | Which Claude Code conversation each session resumes. There is no time limit: a session keeps its conversation until you clear it or Claude Code no longer has it. |
| `~/.crew/voiceos/active.json`, `names.json`, `modes.json`, `colors.json` | Your active sessions, session names, each session's permission mode and its color. |
| `~/.crew/voiceos/notes/` | Notes you took by voice in earlier releases, one Markdown file per project. crew no longer reads them; they are yours to keep or delete. |
| `~/.crew/tasks/`, `~/.crew/tools.json` | crew's own records of the tasks and tools Chat shows (`crew task ls`, `crew tool ls`). Each task's scratch copy is under `~/.crew/tasks/scratch/`. |
| `~/.crew/changelog/` | Each workstream's changelog, readable by you only: its entries, your messages in them, what sessions told you and noted, commits, pull requests and what sub-agents reported. Kept until you delete it (**Delete** on an entry, `crew changelog rm`, or `crew uninstall --purge`), and left out of backups. |
| `~/.crew/voiceos/media/` | Images sessions showed, kept for 30 days. |
| `~/.crew/voiceos/attachments/` | Files you attached, kept for 30 days. |
| `~/.crew/voiceos/machines.json` | The other machines. |
| `~/.crew/voiceos/phones.json` | Your phones, each with a hash of its key (the key itself is only in the phone's link). |
| `~/.config/crew-voiceos/push.json` | The phones that get notifications: where to send them, crew's signing keys, and what was already told (0600). Deleting it and restarting turns them off until crew is next opened on each phone. `crew uninstall --purge` removes it. |
| `~/.crew/voiceos/phones-seen.json` | When crew last saw each phone, and what kind it is. |
| `~/.crew/voiceos/tailscale.json` | Where crew is on your tailnet, while `crew server tailscale serve` shares it. |
| `~/.crew/voiceos/logs/voiceos.log` | The log, rotated into `.1` … `.5` (`crew server logs`). |
| `~/.crew/voiceos/logs/debug-notes.jsonl` | Debug notes (`crew server debug-notes`). |
| `~/.crew/voiceos/remote/` | A remote's own daemon state, socket and log. |

The conversations themselves are Claude Code's, stored where Claude Code keeps them.

## Troubleshooting

**There is no mic, or no voice button.** The mic needs the Soniox key, the voice button all three.
Settings → Voice shows which are set.

**It says a key was refused.** The service behind it did not take the key. Set it again in Settings →
Voice; the next request uses the new one. After a new Soniox key, turn voice on again.

**A key works but requests fail.** The account behind it may be out of credit: crew says it couldn't work
that out, or that voice couldn't start, and `crew server logs --cat=os` has the status the service gave.

**There is no news.** It goes to the tab you looked at last, up to five minutes after you closed it.
If a session's own lines come through and others don't, check the `anthropic` key.

**It says it is reconnecting.** Chat keeps what it showed and reconnects by itself, and your sessions
keep working. A second tab of Chat takes over from the first, which then offers **Use it here**.

**"Can't reach crew's server."** crew's server is not running or not answering. Run `crew` in a
terminal to start it, and `crew server logs` to see why it stopped.

**The page says "Microphone blocked."** Allow the microphone for the page in the browser's site
settings. Browsers give the microphone only to `localhost` or HTTPS pages: on another device, use
the HTTPS proxy link after `crew dev proxy trust` on that device, or Tailscale. On macOS, also check
System Settings → Privacy & Security → Microphone for your browser.

**No notification comes.** On the phone, open Settings → Phone and tablet and press **Send a test**. If the
test arrives, crew was probably on a screen: it waits a minute then. If it doesn't, check that the phone
allows notifications for crew and isn't in a Focus or Do Not Disturb mode, then turn them off and on. The
computer has to be awake and online to send one. `crew server logs --cat=push` says what became of each.

**A session never starts, or stops at once with an error.** Usually Claude Code is not signed in
on this machine: sessions run on your Claude Code login, and crew's server removes `ANTHROPIC_API_KEY`
from their environment, so a key in your shell does not count. The session says why its Claude
stopped, with **Restart**. Run `claude` once in a terminal, sign
in, then send the session something again.

**"This browser has no crew session."** The sign-in cookie is missing. Run `crew server` and
open the link it prints.

**`crew server status` says `up (not answering)`.** The tmux session exists but crew's server does not
answer. Run `crew server` to relaunch it, and `crew server logs` to see why it stopped answering.

**"crew's server needs a few things first."** tmux or `claude` is missing, or not on the PATH of the
shell you ran crew from. Install what it names (`crew doctor --install`), or point
`VOICEOS_CLAUDE_BIN` at your `claude`.

**A machine says "out of reach" or "needs a fix"** (in Settings → **Machines**). It shows the reason. The common ones:

| It says | Fix |
| --- | --- |
| Its host key is not trusted yet | Run `ssh <host>` once in a terminal and accept the key. |
| SSH refused the login | Check your key and that ssh-agent has it (`ssh-add -l`). |
| crew is not installed there | Install crew on that machine, then run `crew server remote`. |
| Its crew server did not start | Run `crew server remote` there, then `crew server remote status`. |
| Missing on that machine: tmux, claude | Install them there (`crew doctor --install`). |
| That machine runs the crew server as a main | Run `crew server stop` there, then `crew server remote`. |
| Host … not found | Check the host name or your `~/.ssh/config` alias. |

**It did the wrong thing.** Type `/debug` and what happened right away. Then
`crew server debug-notes` finds it and `crew server debug-notes show <n>` prints it with the log
around it. `crew debug --tail=20` shows what crew itself ran (starts, stops, key checks).

**Reading the log.** `crew server logs` reads the log of every machine at once and merges it by
time, newest 80 lines. Narrow it down:

- `--since=10m`, `--since=10:02 --until=10:05`, or an ISO time. Times are yours; crew converts
  them for every machine.
- `--level=warn` (warn and error), `--cat=os,sessions`, `--grep=signals` (any case).
- `--machine=vm1` or `--exclude=vm2`; `--machine=main` reads the main alone, without SSH.
- `--lines=200` for more, `--json` for a document.

On the main, crew asks each remote over SSH, even while crew's server is down. A machine that does not
answer is named on stderr (`! vm2 (build box) unreachable: …`) and the others still print. One on
an older crew says `run crew update there`. On a remote, crew asks the main through the link; with
the main away you get that machine's own log and a warning. The log rotates at 20 MB and keeps
five older files (`voiceos.log.1` … `.5`); `crew server logs` reads them all.

## Privacy and cost

**With no keys set**, nothing leaves your machine from Chat but what Claude Code itself sends: your sessions
talk to Anthropic as they always do, on your own login. When one session asks another, the copy that
answers is a short Claude Code run on the same login. So is each changelog write-up: it sends what was
recorded for that piece of work (your messages, what the session said and noted, commits, pull requests, sub-agents'
reports) and the titles and summaries of entries from around the same time. Adding earlier conversations sends
your messages in them, with the start of each answer and what came of it, to sort them; each entry is then written
up like any other. Notifications go out only if you turn them on (below).

**With the Soniox key alone**, audio goes to Soniox while you dictate, and only then.

**With all three keys**, so you can talk to it:

- **Your voice** goes to Soniox while voice is on, and what it says back comes from there.
- **What you ask for, and what the cards show,** go to Soniox, Jev and Anthropic, to match what you
  say to what is on screen: session labels, task titles, branch names, the state of each card.
- **A question you answer by voice** sends its options to Anthropic, to match your words to one.
- **A message you say or dictate** goes to Soniox to become text, and then to your session. One you
  say without "dictation" also goes to Jev, which is how Chat knows it was not a request.
- **What goes on in the session on screen** goes to Soniox while voice is on, so the voice can talk
  about it: a task's summary, the last message you sent it (typed ones too) and the last five lines it
  wrote to be said aloud, up to 300 characters each. A line it says to you goes there in full, and so
  does a question it asks you, with its choices. A command it wants to run does not. The rest of the
  conversation does not either.
- **News** a session didn't word itself sends that reply to Anthropic (up to 6,000 characters of it)
  with the start of your last message. News said aloud goes to Soniox, and to Jev as part of what is on
  screen.

**Notifications**, if you turn them on, reach your phone through its browser's push service (Apple's or
Google's on most phones). They carry the session's name, what it wants (its question included) and what it was
working on, in its own words, encrypted so that only your phone can read them. The command it wants to
run, anything it wrote as code, web addresses, the name of a wanted secret and a plan beyond its title
are left out.

**What stays on your machine:** everything under `~/.crew/voiceos/` (see
[Where state lives](#where-state-lives)). The log records what you sent and where it went, so treat
it as private. Nothing records audio. The [changelog](#the-changelog) in `~/.crew/changelog/` is kept here too. It
keeps your words until you delete them, even after Claude Code deletes the conversation they came from.

**Who can open the page:** crew's server listens on `127.0.0.1` only. Other devices reach it through
crew's dev proxy or Tailscale, and every request needs the sign-in cookie, which is set only by the
link that carries your token, or a phone's own link.

**Cost:**

- **Claude Code sessions** use your Claude plan like any other Claude Code session. The top bar shows your
  usage for the week and the last five hours.
- **The changelog** uses the same plan: a short Claude Sonnet run when a piece of work changes or goes quiet, and
  one or more for each earlier conversation you add. Each message you send also carries a few lines that tell the
  session which entries are open.
- **Dictation** is billed by Soniox by audio time, only while you dictate
  ([Soniox pricing](https://soniox.com/pricing)).
- **Voice** bills each of your keys. Soniox bills the time voice is on, listening or speaking, so turn it off
  when you don't need it. Closing the browser tab turns it off within half
  a minute. Switching to another browser tab does not: it keeps listening. Each request is a Jev call or two
  and sometimes a Haiku one or two, and news is one Haiku call at most per finished turn, none when the session
  wrote its own line.

More: [Chat commands](chat-commands.md) · [Setup and settings](setup.md) · [how crew works](../concepts.md) ·
[every crew command](../commands.md) · [the remote machine tutorial](../tutorials/3-remote-machine.md) ·
[how crew's server is built](../../voiceos/README.md)
