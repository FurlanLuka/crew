# Voice OS

Voice OS is the half of crew's web page that runs a Claude Code session for each crew workstream,
and for each of its tasks, and lets you work with all of them from one page: you type to a session
(or dictate into its box), answer its questions and permissions, and watch its work stream in. The
other half, **Set up**, is where repos, projects, workstreams and machines are configured; bare
`crew` starts the server and opens the page on **Home**, where you pick one. You don't have to
watch a terminal.

It runs on your machine, next to crew. The sessions are ordinary Claude Code sessions on your own
Claude Code login, working in crew's workstreams.

The page is now called Chat. Its top bar reads **crew chat**, Home's card and Set up's buttons say
**Chat** (**Open Chat**, **Open in Chat**), and a phone saves it as Chat. The server behind it, its
binary, its folder and the `crew server` commands keep the name Voice OS.

Nothing is spoken. The page has no router, no spoken replies and no listening modes; what is left
of voice is dictation, which turns what you say into text in the box. The page's `/`
commands and where each action lives: [Voice OS commands](voice-os-commands.md). New to it?
[Working with Voice OS](../tutorials/2-voice-os.md) walks through it step by step, after
[the first tutorial](../tutorials/1-install-and-first-worktree.md).

![Voice OS on store/main on Build box: its stream serving product images from the CDN, its web, api and worker dev servers, store/wrk1 waiting elsewhere, and the active sessions as tabs](../images/voice-os/hero.png)

## Contents

- [What you need](#what-you-need)
- [First run](#first-run)
- [Set up and the setup session](#set-up-and-the-setup-session)
- [From two repos to a working feature](#from-two-repos-to-a-working-feature)
- [Home, machines and Settings](#home-machines-and-settings)
- [Writing to sessions](#writing-to-sessions)
- [Dictation](#dictation)
- [Active sessions](#active-sessions)
- [Session names](#session-names)
- [Questions, plans and permissions](#questions-plans-and-permissions)
- [Permission modes](#permission-modes)
- [Auto mode and approvals](#auto-mode-and-approvals)
- [Queued messages](#queued-messages)
- [Docs, images and sub-agents](#docs-images-and-sub-agents)
- [Attaching files](#attaching-files)
- [Sessions asking each other](#sessions-asking-each-other)
- [Tasks and tools](#tasks-and-tools)
- [Model and working line](#model-and-working-line)
- [Context meter](#context-meter)
- [Slash commands](#slash-commands)
- [Dev servers](#dev-servers)
- [Notes and debug notes](#notes-and-debug-notes)
- [Discord](#discord)
- [On your phone](#on-your-phone)
- [The Voice OS tab](#the-voice-os-tab)
- [Other machines](#other-machines)
- [Running Voice OS](#running-voice-os)
- [Where state lives](#where-state-lives)
- [Troubleshooting](#troubleshooting)
- [Privacy and cost](#privacy-and-cost)

## What you need

- **crew**, installed. Voice OS shows crew's workstreams and adds nothing of its own. With no
  workstream yet, [Set up](#set-up-and-the-setup-session) makes one for you (or type it out with
  [the first tutorial](../tutorials/1-install-and-first-worktree.md)).
- **tmux**, because Voice OS runs in a tmux session that crew keeps alive.
- **Claude Code** (`claude` on your PATH), signed in. Every session is Claude Code on your login,
  on whatever plan you already have.
- **A Soniox API key**, only if you want dictation. Everything else works without it.
- A **browser**. Voice OS works on macOS and Linux (x64 and arm64). The Linux builds need glibc, so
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

Open the **localhost** link on the machine running Voice OS. The link signs that browser in by
setting a cookie. If you lose the cookie, or want to sign in from another browser, run
`crew` again: it reprints the links without restarting anything.

> **Microphone access.** Dictation needs the microphone, and browsers allow it only on `localhost`
> or over HTTPS. The localhost link always works on the machine itself. To dictate on a phone or
> another computer, open the proxy link once crew's dev proxy serves HTTPS and that device trusts
> crew's certificate authority (`crew dev proxy trust` shows how, once per device), or use
> [Tailscale](#add-your-phone). Without it, everything but dictation works.

On a phone Voice OS has a layout of its own, and the phone gets a link of its own that stays
signed in: see [On your phone](#on-your-phone).

**The Soniox key.** Without it the mic in the box is greyed out and a notice points at Settings →
Keys. The key is checked with Soniox before it is saved, and a rejected one is shown in red with
what to do. A key saved while the server runs, on the page or with
`pbpaste | crew server keys set soniox` in a terminal, is used from your next dictation on, with no
restart. Get one from your Soniox account at [soniox.com](https://soniox.com); it is billed per use
(see [Privacy and cost](#privacy-and-cost)).

**On a fresh crew**, Home greys out Chat until a workstream exists: open **Set up**, pick your
checkouts and make a workstream, and [the walkthrough](#from-two-repos-to-a-working-feature) goes
from there to a working feature.

## Set up and the setup session

**Set up** is where crew is configured, one machine at a time: repos (install, dev servers,
environment), projects and their workstreams, machines, backups and settings, each a form that runs
a `crew` command and shows it. Beside the forms, each machine has its own **setup session**: a
Claude Code session in your home folder, with the crew CLI, that you type to in Set up's **Setup
with Claude** chat. It reads a repo, works out its install and dev servers, asks only what it can't
know and records it with crew commands; the chat shows each command it recorded.

The setup session belongs to Set up. It never gets a tab or a row on Home, and its questions and
permissions are answered in the chat. It still runs on every machine, started with the server and
kept running, so the chat answers whenever you open it. [The Set up guide](setup.md) walks every
page and the chat.

It runs in auto mode like every session, and it asks before anything destructive. crew moves a
removed checkout to its trash and empties it in the background, and deletes the workstream's `crew/…`
branches, so treat a removal as final.

A new workstream shows up on the page by itself within a few seconds, because Voice OS rereads
crew's workstreams every 10 seconds. It starts inactive: activate it to work with its main session.

## From two repos to a working feature

This is the whole loop on two small repos: `store-api` serves products and `store-app` lists them
from `API_URL`. Each dev command must listen on the port crew hands it in `$PORT`
([Tutorial 1](../tutorials/1-install-and-first-worktree.md#dev-servers) says how).

1. **Set it up.** In Set up, tick both checkouts and make a `store-front/main` workstream with them,
   then ask Setup with Claude: "Work out the dev servers for store api and store app, and wire the
   store app's API URL to the store API." The setup session reads each repo, records its dev server
   with `crew dev add` and the binding with `crew add binding`, and runs `crew check repo` until
   each passes.
2. **It reports back** in the chat, with a line for each crew command it recorded.
3. **The workstream appears.** `store-front/main` shows up on the page, under its project.
4. **Activate it and start its servers.** Open it, press **Activate**, then **Start** under dev
   servers. Both come up on this workstream's own ports.
5. **Build something.** Type (or dictate) "Add a search box to the store app's product page that
   filters the products by name as you type. When it works, take a screenshot of the page and show
   it to me." The session writes the code, restarts the servers through crew and checks its work.
6. **See the result.** If its Claude Code has a browser tool (for example the Playwright MCP
   server), it tries the page in a browser and its screenshot shows in the session's stream, on
   whichever device you are using. Without one, it checks what it can from the shell and tells you
   what to look at.

## Home, machines and Settings

Chat opens on **Home**. It lists your workstreams grouped by project, from every machine, each
with its state, and whatever waits on you comes first. A workstream is one line of work: its main
session (the one with the real checkout and the dev servers) and the tasks beside it (see
[Tasks and tools](#tasks-and-tools)). From Home you activate a workstream, open one, or start a new
plain session.

![Home: store/wrk1 asks where the worker should pick up the order emails, so it sits first and tinted with Answer ringed; under it store/main on This Mac and on Build box, and on the right a card for This Mac and Build box](../images/voice-os/answer.png)

The bar along the top has the crew chat mark (back to crew's Home), **Home** with its count, a tab for
each active session with its state dot (and its machine when it is not This Mac), and **New**. New
opens a menu: New session, Activate a workstream, and each machine, which opens that machine's page.
Your Claude usage (weekly and 5-hour) and the settings gear are on the right; the gear becomes a
**Settings** tab while Settings is open.

![The New menu open under the top bar: New session, Activate a workstream, then This Mac and Build box with what each holds](../images/voice-os/new-menu.png)

Drag a session's tab to put it somewhere else, or focus it and press **Alt+←** / **Alt+→**. A white
line shows where it will land. Home's list follows the same order, and it is kept across restarts.

![Build box's store/main tab being dragged in the top bar, dimmed, with a white line between Home and This Mac's store/main where it will land](../images/voice-os/tab-drag.png)

**Groups** keep a long bar short, and let you keep sets of sessions apart (say Work and Personal)
across projects. Drop a tab on the middle of another tab (an outline shows it, where the edge shows a
line) and name the group; it gets its own colour, which you can change. Drop a tab on the middle of a
group to add it. A group is one chip: its sessions' dots, the one that needs you first, its name, and
how many it holds, the count red when one of them needs you. Click it and the bar holds only that
group, its tabs inside its colour, with **‹** at the end to bring the rest back; Esc closes it too,
and a red dot on **‹** says a session outside it needs you. Opening a session outside the group, or
activating one, closes it; a task of one of its sessions keeps it open. Right-click a tab (a long
press on a touch screen) to add it to a group, start one with another tab, or take it out;
right-click a group to open, rename, recolour or ungroup it. Home lists each group first, in its
colour and in the bar's order, with **Open group ›**; the workstreams in no group stay under their
projects. A group holds main sessions and plain sessions, never a task. A group left with one session
turns back into a tab, a deactivated session leaves its group, and groups are the same in every
browser and kept across restarts.

**A machine's page** is where you go into a remote. A switcher on top moves between All machines and
each machine. A machine's header says whether it is connected, its host, **Open in Set up** for a
remote, and **New session on …**. Below a search field come its plain sessions, then its workstreams
grouped by project. A workstream with words waiting for it shows them ("1 waiting: …"); a machine
out of reach has its rows dimmed and says why. **Activate** on a row starts that workstream's main
session: it gets a tab and a row on Home, and the page stays where it is. Workstreams are made in Set
up, not here.

![Build box's page: the machine switcher, Build box connected at dev@store-vm, Open in Set up, and New session on Build box ringed, then its plain sessions and store/main, active](../images/voice-os/machine.png)

![All machines: This Mac and Build box, each with its plain sessions and its store workstreams, every one active with Open](../images/voice-os/activate.png)

**Plain sessions.** Not everything needs repos. **New session** (on Home, in the New menu, or on a
machine's page) opens a dialog: pick the machine, a folder there (your recent ones are a click
away; home when you name none) and a name. It is a plain Claude conversation with no crew
instructions and no dev servers, and it is active at once. **Remove** on its page stops it and drops
it from the list, leaving the folder alone. crew keeps them per machine as folder workstreams of the
reserved `chat` project, so each is `chat/<id>` (`crew ls workstreams chat` lists each by its name;
the older `crew chat add`, `crew ls chats` and `crew chat rm` still work). Set up's **New workstream
→ A folder** makes the same kind of folder workstream under a project and name you pick, and that
one is a crew session: it gets crew's instructions and a workstream page, where a plain session
(`chat/<id>`) is a bare conversation.

![The New session dialog over Home: This Mac picked over Build box, ~/notes as the folder, research as the name, and Start session ringed](../images/voice-os/new-session.png)

**Settings** is one page with a menu down the side: your phone ([On your phone](#on-your-phone)),
the dictation key, [Discord](#discord), session names, your machines, and **Always open Chat**, which
skips crew's Home.

![Settings, opened on Your phone: the side menu, no code yet with New code and the three steps, the recommended Tailscale checklist, and the phones iPhone and Work phone with Revoke](../images/voice-os/settings.png)

Click a row or a tab to open that session. Opening a session only shows it. An inactive session's
page shows its history and an **Activate** button, with no input box (see
[Active sessions](#active-sessions)).

**Esc** goes up one level: from a session to Home (or to the machine's page, for one you opened from
there), and from a machine's page or Settings to Home.

The session page shows the conversation as it streams, what the session waits on (a question with
its options, a plan, a permission) docked right above the box, what went wrong under its header (a
blocked call, a remote that dropped, a crash with Restart), and beside it the workstream: its tools,
its main session, its tasks, its dev servers, the sub-agents at work and other sessions' asks. The
same side is there on the main session and on every task. Only the stream scrolls.

![A session page: store/main on This Mac with its stream and a diff, its web, api and worker dev servers, and store/wrk1 and Build box's store/main elsewhere](../images/voice-os/session.png)

## Writing to sessions

What you type in a session's box goes to that session, word for word, as if you had typed it into
Claude Code. There is nothing in between deciding where it goes: off a session's screen (Home, a
machine's page, Settings) the box takes only `/` commands, and words never reach a session you are
not looking at. To write to another session, open it.

Every session opens its messages to you with a short line, the one it would once have said aloud.
The page shows that line as the message's first line, followed by the detail.

A few things change what typed words do:

- **The session is working.** What you send waits in its queue (see
  [Queued messages](#queued-messages)). Start with **"by the way"** (or "btw") to ask aside instead:
  a short fork of its conversation answers beside the work, with every tool denied, and the answer
  shows as its own small grey bubble. A question the fork cannot answer beside the work is queued
  after it, and one that would change the work asks you first: **Stop and switch to this?**, with
  **Switch now** or **After this**. Asides are not saved and are gone after a restart. Words that
  carry files never go aside.
- **The session waits on you.** With a question, plan, permission, or a held `/clear` or `/compact`
  open, you answer it with its buttons. What you type stays in the box, with **Answer it with the
  buttons above**, so a "yes" meant for the session never approves something by accident; it goes
  once you have answered. A "by the way" question still goes, answered aside while it waits.
- **No session on screen.** The words stay in the box with **Open a session to send it**.
- **A task** runs when you write to it, though it is never active.

## Dictation

The mic at the right of the box turns speech into text, and that is all it does: the words land in
the box, word for word, for you to read, edit and send. Nothing you say is ever sent to a session
by itself.

Click the mic and talk as long as you like; pauses never
end it. The words show live after what you had typed. **Done** puts them in the box; **Discard**
throws them away (it asks once more when there are words). Each dictation opens the microphone for
itself and lets it go after. Only the tab you dictate in sees the words, live or kept: another tab
or device never shows them. Words you kept land in the box once; coming back to the box later does
not bring them again. If the dictation cannot run (no key, Soniox failed), the reason shows beside
the box and the dictation ends; leaving the page, or opening another screen, mid-dictation throws it
away, even after Done: a dictation belongs to the box you started it in. Soniox works out
which language you are speaking, and you can mix languages within a sentence.

Dictation needs the Soniox key (see [First run](#first-run)) and the microphone, which browsers give
only to `localhost` and HTTPS pages.

## Active sessions

You activate the few sessions you are working with; the rest stay stopped until you activate them.

- **Active:** Voice OS runs the session's Claude. It has a tab in the top bar and a row on Home.
- **Inactive:** no Claude process. You can still browse it on the page and activate it there. Its dev
  servers keep running (crew owns them), but Voice OS offers no fix when one dies.

![Home: store/wrk1 asking first with Answer, store/main on This Mac and on Build box, store/wrk2 dimmed because Lab box is out of reach, and a card for each machine](../images/voice-os/active.png)

- **Activate** (on a row of a machine's page, on an inactive session's page, or **New → Activate a
  workstream**) starts the session and resumes its conversation. A workstream Set up has just made
  opens once Voice OS has listed it.
- **Deactivate** (in the session's header) stops the session and drops everything Voice OS still
  held for it (queued words, questions). Its conversation is kept for the next time. Deactivating
  the session on screen keeps you on it.
- On a machine that is out of reach, activating adds the session to the set and it starts when the
  machine is back. Its row stays on Home ("… · Build box out of reach"); if the workstream was
  removed, the row reads "gone". Deactivate it to let it go.
- A setup session is never active: it runs for Set up's chat (see
  [Set up and the setup session](#set-up-and-the-setup-session)).
- The active set is kept in `~/.crew/voiceos/active.json` and survives restarts (see
  [Running Voice OS](#running-voice-os)).

## Session names

By default a session is called by its workstream (`store-front/main`). You can give it a name of
your own, such as "api work", and Voice OS shows that name everywhere.

- Click **Rename** on a session's header, or use Names in Settings, type the name and press Enter.
  An empty name clears it and brings back crew's label. Esc keeps the old name.
- A name belongs to one session: a name that is already taken is refused. Names can be up to 60
  characters.
- A named session is never shown with its machine in front: you chose the name to stand on its own.
- Names are kept in `~/.crew/voiceos/names.json`. They are Voice OS's own and change nothing in
  crew or git.

> The active set and names are Voice OS preferences, not crew state, so they have no `crew`
> command. Use the page.

## Questions, plans and permissions

When a session asks you a question, shows a plan or asks for permission, the page docks it above the
text box as a raised card: a title that asks, what you are judging (the command, the plan, the
options), and the answers on the right, the main one last. The session's tab and its row on Home turn
red until you answer.

![store/wrk1's question docked above the text box: where the worker should pick up the order emails, with A Redis queue, A jobs table in Postgres, Send them inline for now and Something else…](../images/voice-os/question.png)

A permission says what it wants to do ("Run a command?"), why when the session said, and the
command itself, with each program it runs picked out.

![store/main asking to run uv run alembic upgrade head, with Deny and say why…, Deny and Allow, docked above the text box](../images/voice-os/permission.png)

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

Each session has a permission mode, shown on the chip left of its text box. Tap the chip and pick
one, or type `/mode plan` (or auto, ask, skip). The session switches at once and keeps the mode until
you change it, across restarts too, and its stream shows the change ("Mode: Plan").

- **Auto**, the default: Claude Code's classifier lets routine work run and blocks what looks risky
  (see below).
- **Plan**: the session plans and changes nothing. Approving its plan puts it back in the mode it had
  before Plan.
- **Ask**: every permission comes to you as a card, the way Claude Code asks in a terminal.
- **Skip**: Claude Code's skip-permissions mode. Everything runs, nothing is checked. A session in
  Skip shows **skip** on its tab and on Home. Claude Code refuses Skip when it runs as root, so on
  such a machine the session stays in the mode it had, with a line saying why.

Questions and plans always come to you, in every mode. Set up's chat stays in Auto.

## Auto mode and approvals

Sessions start in Claude Code's **auto** permission mode. Routine work runs without asking, and
Claude Code blocks a call it judges risky instead of running it. You do not approve every file
edit and command. Plans and questions are different: they always wait for you, in any mode.

Whether auto mode is available depends on your Claude Code account, model and settings. Voice OS
asks for it but does not check what Claude Code did with the request; any permission prompt
Claude Code raises comes to you like the others.

When auto mode blocks something, the session page docks a card with a red dot above the text box that
says what the session was trying to do ("Auto mode blocked this · store/wrk1 tried to run make
deploy-staging").

![store/wrk1 with "Auto mode blocked this" for make deploy-staging docked above the text box, and an "Allowed once" line for its git push in the stream](../images/voice-os/approval.png)

- **Allow once** lets that one call through. The session retries it, and the stream shows **✓
  Allowed once: …**. Only that call is allowed: auto mode is back for the next one, and any
  allowance still unused ends with the turn.
- **Leave it blocked** dismisses the card. The session carries on without it.

> **Trust.** Auto mode is Claude Code's own safety check, and your Claude Code settings (allow and
> deny rules, CLAUDE.md files, plugins) still apply, because sessions load your user, project and
> local settings. Voice OS never widens what a session may do on its own: "Allow once" lets one
> call through, and "Always" saves only the rule Claude Code itself suggested. A session's
> environment has `ANTHROPIC_API_KEY` and the Soniox key removed.

## Queued messages

A session works on one thing at a time. What you send while it is busy waits in its queue, folded
into the text box as **2 queued**. Click it to see them in order, each with **▲ now** and **✕
cancel**. Each message goes in order when the current work ends.

- **▲ now** sends that message at once. It interrupts the current work and goes first, unless agents
  the session started are still running: then the words are folded into the running turn instead,
  read between its tool rounds.
- **✕ cancel** removes it from the queue.

Questions you mark with "by the way" don't queue: they are answered aside (see
[Writing to sessions](#writing-to-sessions)).

## Docs, images and sub-agents

- A screenshot, chart or diagram that a session makes shows inline in its stream. Voice OS stores
  the image and serves it itself, so it shows on your phone too. Images are kept for 30 days.
- Docs and artifacts a session links (claude.ai artifacts, Google Docs, Sheets and Slides, Drive
  files, Notion pages) become cards in its stream. Click one to open it.
- While a session runs sub-agents, the **sub-agents** panel lists each one with its current step.
- Click a sub-agent's card, or the "start a subagent" line in the session's stream, to open its
  transcript: its calls, results and text as they happen, and its last words as its report once it
  ends. The last ten sub-agents of each session are kept until Voice OS restarts or the conversation
  is cleared.

## Attaching files

You can hand a session a screenshot, a log or any other file. On a session's page, paste it
(Cmd+V), drop it anywhere on the page, or click the paperclip beside the box. The same works in Set
up's Setup with Claude chat. Each file becomes a chip above the box, a thumbnail for an image and
the name and size for anything else, and every tab you have open shows the same chips. The ✕ on a
chip takes it off. With no session on screen there is nothing to attach to, so the page says "Open
a session to attach files." and keeps nothing.

![Two files waiting above the box, cors-error.log and search-spec.pdf with their sizes, and the paperclip ringed](../images/voice-os/attachments.png)

The files go with the next words you send that session. Pressing Enter with only files in the box
sends them on their own. A file still uploading when you press Enter holds the message until it is
in. A "by the way" question goes queued when it carries files, because the side answer has no tools
to open them.

Claude gets each file as a path on the machine the session runs on and opens it itself, so any file
type and size up to 20 MB works, and a session on another machine gets its own copy before your
words arrive. Up to 10 files wait on a session at a time. Chips you never sent are gone after a
restart, and the files themselves are kept for 30 days.

## Sessions asking each other

Your sessions can reach each other, on the same machine or across machines, in two ways: they
**ask** a question, or they open a **task** for work. Each session has a tool for each, and one for
secrets, and they use them when the work needs another workstream. You can also just tell a session
to: "ask checkout which retry limit it used", "open a task on checkout to add the new field".
"checkout" means the session on the asking session's own machine first, and a name that still
matches two sessions comes back to the asking session as a list to pick from.

**Asking.** `ask_session` gets an answer without interrupting the other session. Voice OS makes a
copy of that workstream's main session, and the copy answers from what the session knows. When it
has to look something up it can read and search files in that session's own folders and its Claude
memory, nothing else: it cannot run commands, change files or reach another workstream. Its search
is Voice OS's own, so it works whatever search tools your Claude Code has. The asking session waits
for the answer, up to three minutes, and can get files back with it. The other session never
notices. If answering would mean running something (the tests, a server, a query), the copy says so
instead, and the asking session opens a task there or asks you.

**Opening a task.** `open_task` puts a task on a workstream: the asking session's own when it names
none, or the one you named. The task waits there as Not started until you start it. Nothing runs on
the other workstream by itself, and its main session isn't interrupted. When the task is closed,
what it did comes back to the session that opened it, as a done task in that session's workstream,
on whichever machine it is. A report like that starts nothing either. See
[Tasks and tools](#tasks-and-tools).

**Secrets.** Files that look like secrets (`.env`, keys, certificates, credentials) never go through
asks or tasks, and the copy never reads them. A session that needs one asks with `request_secret`,
naming an env variable (`STRIPE_KEY`) or a file in the other session's folders, and you are always
asked first: "Store front wants a copy of checkout's STRIPE_KEY. Allow?" The request docks above the
box on the asking session's screen, like a permission. Allow, and Voice OS copies it straight from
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

The asked session shows asks and secrets beside its stream: who asked, the question (or "copy of
STRIPE_KEY"), and the step the copy is on. Its own conversation stays clean, since it never saw
them. Click an ask's row, or **View steps** on the asking card, to see the copy's steps: every read
and search, what it said along the way, and the answer that went back. A row fades ten minutes
after it ends.

A session can make three requests to other sessions per turn, so two sessions never keep each other
going while you are away.

## Tasks and tools

A **task** is a piece of a workstream's work with an agent of its own. It is numbered within the
workstream, so `store-front/main#7` is task 7 of store front main. The task's agent works in its
own scratch copy of the workstream's repos, made from the main checkout on a branch of its own. The
copy has no `.env`, no install and no ports: installs and dev servers stay with the main session, and
a task that needs one asks the main session or says so in its status. A workstream that is just a
folder has no copy to make, so its tasks work in the folder.

A task's agent edits only its own folder. Voice OS refuses its Edit, Write and NotebookEdit on any
file that resolves outside the copy (symlinks and `..` followed), naming the folder it may write
in, and refuses the obvious shell writes into the main checkout: a `>` or `>>` into it, `cd` into
it, `git -C <checkout>` with a command that changes it. Like the refusal of installs, it keeps the
agent on its copy; it is not a wall a determined command can't get past.

A task can start with what the main session already knows. Tick **Start with the main session's
context (summarised)** in the New task sheet. Its first run then starts from a copy of the main
session's conversation, compacted first to what the task needs and told that it now works in its
own copy, not the main checkout; then it reads the task. The main session itself is never changed.
When the main session has no conversation yet, the task starts fresh and says so on its screen.

A task is Not started, Working, Waiting (on something outside), Needs you or Done. Its agent keeps
that status current, with one sentence on where it stands and a few lines such as a branch or a PR,
and the task's screen shows them on top. A task's screen is tinted, so you can tell it from the main
session at a glance. Its side is the workstream's, the same as beside the main session.

You make a task from the workstream's side on the page (**+** by Tasks), or with `crew task add`.
Made from a workstream's side or a task's screen, the New task sheet is for that workstream and asks
no other; it asks which workstream only where none is on screen. The page can save it Not started or
start it at once; from the CLI it is saved Not started. Opening a task and writing to it starts it.
A task's agent has three tools of its own besides the ones every session has: `set_status` for its
status, `ask_main` to ask its workstream's main session a question (a read-only copy answers, as
with `ask_session`), and `hand_over`.

When the work is done there are two ways out. **Hand over** gives the main session what the task
found and the branch it made, queued like any message. It arrives as information, not an
instruction: the main session tells you what came back and merges only when you ask. **Close**
ends the task: crew trashes its scratch copy and deletes its branch, unless the task was handed
over and the branch isn't merged yet. A closed task stays listed for a week, folded away, and can
be reopened. Removing a workstream closes its tasks first.

**Ask or task.** Another session asks a question when it only needs to know something: the answer
comes back in a few minutes and nothing changes over there. It opens a task when something has to be
done in another workstream. That task waits on that workstream, Not started, until you start it;
when it is closed, its result comes back to the session that opened it (see
[Sessions asking each other](#sessions-asking-each-other)).

A **tool** is a prompt you saved once to run again, such as a review or a changelog. Tools belong to
the machine and show on every workstream's side. Running one sends its prompt to the workstream's
main session, or makes a new task with it that starts at once, and it offers the place it ran last.
Make and edit tools on the page or with `crew tool add` and `crew tool set`. crew keeps every task
and tool (`crew task ls`, `crew tool ls`); Voice OS only shows them and runs the commands.

## Model and working line

Beside the permission chip, a second chip says which model the session runs on ("Opus 5.5 · 1M"),
as Claude Code reports it when the session starts, after a clear and after a switch. Tap it and pick
Opus, Sonnet or Haiku: it is the same switch `/model` makes, for the next turn, and the chip changes
once the session has taken it.

While a turn runs, the session shows it is at work for the whole of it, so it never looks idle. A
tool call still running has three soft dots and its clock on its own line; while it thinks, a
"Thinking" line with the time sits at the bottom of the stream; a reply arriving has its caret. When
it needs you, the bottom line says so in red, like its tab. When the turn ends it all goes away. The
session's dot on its tab, in the header and on Home turns while it works, and **Stop turn** in its
header stops it.

## Context meter

Right of a session's text box, a meter says how full its context is ("42k / 200k" of the model's
window). It turns amber as Claude Code gets close to compacting on its own and red just before it
does (hover it for the exact numbers), and it updates after every turn, a compaction or a clear. Tap
it for **Compact** (summarize the conversation so far) or **Clear** (start a fresh one): either goes
to the session as `/compact` or `/clear`, so Voice OS asks you to confirm first, as it does when you
type them.

## Slash commands

Type `/` at the start of a session's box, or in Set up's chat, and a menu opens with that session's
commands: Claude Code's own that work here, your project and user commands, skills and plugin
commands, each with its description, then the page's own under **Chat**. Typing narrows it, the arrow keys move,
Enter or Tab picks, Esc closes. Picking one of Claude's fills it in so you can add what it should work
on (`/review the auth change`), and it goes to the session as words, as in Claude Code. The list
follows the session: a skill it discovers or a plugin you add shows up without a restart.

Voice OS's own commands run on the page instead of going to Claude: `/reload-plugins`,
`/reload-skills`, `/model`, `/mode`, `/stop`, `/debug`, `/update` and `/restart`.
[Voice OS commands](voice-os-commands.md#voice-oss-own--commands) says what each does.

## Dev servers

Voice OS starts, stops and watches each workstream's dev servers through crew, on that workstream's
own ports. They belong to the main session: a task has none of its own. Beside the session, the
**dev servers** list shows each server with its state and two small icons at the row's end: its
log, and the open icon (its URL is the icon's tooltip), with **Start**, **Restart** and **Stop**
under them. A workstream whose repos have no dev servers has no list: a repo without servers (a
library, infra) is a whole repo.

![The dev servers panel: web and api with a logs icon and an open icon, worker with a logs icon only, web's logs icon ringed, then Restart and Stop](../images/voice-os/dev-servers.png)

The logs icon opens that server's log in a window with a tab for each server. It follows new lines
every two seconds, marks error lines in red, and stays where you are when you scroll up. **Pause**
stops following, **Copy** takes the lines, and **Restart dev servers** restarts the workstream's
servers. Esc closes it.

![web's log in its window over store/main's page: running on localhost:54010, tabs for web, api and worker, Vite's output with its hmr updates, and Pause, Copy, Restart dev servers and Close](../images/voice-os/dev-logs.png)

When a server of an active session dies after a start, the dev servers list offers **Fix …**: it
hands that workstream's main session the failure, with its log. Asking the session why they fail
("check the dev server logs") is work like any other: it reads them with `crew dev logs`.

## Notes and debug notes

**Debug notes** are for when Voice OS itself gets something wrong: a stream that stopped updating,
an answer that went to the wrong card, a button that did nothing. Type `/debug` and what went wrong
in any box (`/debug the plan card stayed after I approved it`); the page says "Debug note saved".
A note can be as long as the box allows (20,000 characters). Each
note is saved with a snapshot of the moment (the screen, the sessions with their status and queue,
what was waiting, the fix offer) to `~/.crew/voiceos/logs/debug-notes.jsonl`, next to the log.
Include them if you report a bug.

**Notes** are the ideas and reminders you took by voice in earlier releases, kept per project in
plain Markdown files (`~/.crew/voiceos/notes/<project>.md`, general ones in `_general.md`). Nothing
writes new ones now, and the page has no notes view; ask a session to read the file when you want
to work from one.

Read both from a terminal, or have an agent read them:

- `crew server notes store-front` · `crew server notes` (general) · `crew server notes --all`
- `crew server debug-notes` lists the debug notes, numbered; `crew server debug-notes show 3` prints
  one whole, then the log around it (`--around=2m` for more).

Notes and debug notes live on the main. On a remote these commands ask the main through the link.

## Discord

With Discord set up, ask a session to send something there ("send that screenshot to Discord",
"post the summary in Discord") and it runs `crew server discord send`, from this machine or any
remote: the main posts it with your bot. Messages go to the chat of the channel picked at setup, or
to a text channel you pick under **Settings → Discord → Messages** (or `crew server discord setup
--text-channel=<name>`). Sessions are told about it only when Discord is set up, and they post only
when you ask. Settings → Discord walks the setup; `crew server discord off` turns it off.

## On your phone

I use Voice OS on my phone as an app on the home screen. It opens full screen, stays signed in,
and has a layout made for one hand.

### Add your phone

Open **Settings** (the gear at the top right). **Your phone** is the first section. Press **New
code** and it shows a QR code, and beside it where the code leads: through crew's proxy on this
network, through Tailscale, or only this Mac, which a phone can't reach.

![Settings, Your phone: a QR code with three steps (scan it, add it to the home screen, open it from there), reached at voice--os.192.168.1.20.nip.io through crew's proxy, New code and Trust crew's certificate on the phone; the recommended Tailscale card with Tailscale running and signed in on this Mac, HTTPS for the tailnet still off with Turn it on in Tailscale, and Put Voice OS on Tailscale with Set it up; then two phones, iPhone and Work phone, each with Revoke](../images/voice-os/settings-your-phone.png)

Scan the code with the phone's camera. The link carries a key of the phone's own, so it opens
signed in. crew keeps only a hash of that key, so the code is shown only until you leave the page,
and every **New code** adds another phone to the list. Each phone you add shows up below the code with
when it was added and last opened.

Through crew's proxy, the phone has to trust crew's certificate first, or the page loads without the
microphone for dictation. **Trust crew's certificate on the phone…** says how, once per phone. The
proxy only works on the same network as this machine.

Tailscale is the way I recommend. Only your own devices reach Voice OS, it works away from home,
and the phone gets a real certificate with nothing to trust by hand. The **Reach it with Tailscale**
card is a checklist: Tailscale running and signed in on this Mac, HTTPS turned on for your tailnet
(**Turn it on in Tailscale** opens the admin page), then **Set it up** (**Put Chat on Tailscale**) to put it on Tailscale.
Install Tailscale on the phone too and sign in with the same account. Once Voice OS is on Tailscale
the card says **On Tailscale**, with **Stop serving** to take it off, and new codes lead there.
Make a new code after switching, since a code made before still points at the proxy.

### Save it to the home screen

Opened in the browser, the phone's link first shows how to save it. On an iPhone, tap **Share** in
Safari and choose **Add to Home Screen**. On Android, tap **Install**, or when there's no button
open the browser's menu and choose **Add to home screen**. **Use it in the browser instead** skips
this.

![The iPhone install guide: Put Voice OS on your home screen, step 1 Tap Share below, step 2 Choose Add to Home Screen, and Use it in Safari instead](../images/voice-os/phone-install-iphone.png)

![The Android install guide: Install Voice OS with an Install button, a note to use the menu and Add to home screen when there's no button, and Use it in the browser instead](../images/voice-os/phone-install-android.png)

From then on, open it from the home screen.

### The phone layout

**Home** lists your workstreams under their projects, one row each, with the groups you made on the
desktop first, each under its name in its colour. The one waiting on you comes first, its line in
red with what it asks. Each row says how long the session has been working or waiting. **+** and the
gear are at the top. Tap a session to open it.

![Voice OS Home on a phone: 3 sessions on 2 machines, one needs you; store/wrk1 asks where the worker should pick up the order emails, waiting 15 minutes; store/main on This Mac working for 7 minutes and store/main on Build box for 10](../images/voice-os/phone-home.png)

A session is its stream, with back on the left, the name with its state in the middle and **⋯** on
the right. To go back, swipe from the left edge of the screen as in any app, or use the phone's own
back gesture.

![store/main on a phone: the request to add a search box to the catalog, the reads and edits, a diff of CatalogPage.tsx, 14 tests passing and the answer still streaming](../images/voice-os/phone-session.png)

The bar at the bottom is the session's box: type and tap send, or tap the mic to dictate. While you
dictate the bar shows the words as they come, with **Discard** and **Done**; Done leaves them in the
box to send from there. Off a session (Home, Settings) there is no box; words you dictated there
stay, with **Open a session to send it** where the send button would be.

A question, a plan or a permission sits at the end of the stream, right above the bar, so you
answer it with your thumb. Messages waiting behind the current turn show as **2 queued** just above
the bar; tap it to see them, with **Send now** and **Cancel** for each.

![The queued sheet on a phone: Queued, sent in order once this turn ends, with "then run the e2e tests for the catalog" and "and open a PR when they pass", each with Send now and Cancel](../images/voice-os/phone-queue.png)

![store/wrk1 on a phone waiting on a question at the end of its stream: where should the worker pick up the order emails from, with A Redis queue, A jobs table in Postgres, Send them inline for now and Something else](../images/voice-os/phone-question.png)

**⋯** opens what the desktop keeps beside the stream, full screen: the session's mode, model and
context, the workstream's tools and a new task, its dev servers and agents, and where it runs, then
rename and deactivate (a task has neither, since it belongs to its workstream). **Done** at the top
right closes it.

![⋯ for store/main: status running, cost $0.64, Stop turn, Auto, Opus 5.5 1M and 412k of 1M; the web, api and worker dev servers with Restart and Stop; store/wrk1 waiting and Build box's store/main working elsewhere; and where it works](../images/voice-os/phone-more.png)

**Settings** (the gear on Home) is one scroll of sections, like the phone's own settings: your
phone, keys, Discord, names and machines.

![Settings on a phone: Your phone, then Keys and the other sections, each a rounded block](../images/voice-os/phone-settings.png)

A phone stops the microphone when the app goes to the background or the screen locks; a dictation
in progress then ends, and what you had said is kept in the box.

### Revoke a phone

Lost the phone, or done with it? Press **Revoke** next to it in Settings → Your phone. Its link stops
working on its next request, even in the saved app. From a terminal it's
`crew server phones rm <id>`, with the ids from `crew server phones`.

## The Voice OS tab

Home has a third card, **Voice OS**, beside Chat and Set up. It opens `/os`, the voice-first page,
with the same sessions Chat shows. It runs through a generative-ui session server (hosted at
`https://api.voiceos.lukafurlan.com`; `VOICEOS_GENUI_URL` points it elsewhere), which needs its
browser key: `pbpaste | crew server keys set genui`, or Settings → Keys. Without the key the tab shows
one card saying so, and Chat works as before. The key reaches the page; the session server ties each
session to the page's own address, so the key alone opens nothing elsewhere. After you revoke a
phone, set a new `genui` key too: the phone's browser had the old one.

One big card in the middle holds what you are working on: a session, a task, or a list (**Sessions**
or **All tasks**, beside the wordmark at the top until something is parked, then at the bottom
left). It opens on the oldest thing that needs you. Opening something else parks what was there on the
left as three lines of text, newest first, and the rail slides in with the first: its name with its
dot, its state in its colour ("Needs you · plan", "Working · 7 of 12 tests", "build-box is offline"),
and in grey what it waits on ("Approve the plan?", "A call was blocked: git push") or else the last
thing it said. A list shows its top row. A line too long for the rail ends in an ellipsis, and
hovering it shows the whole line. Click an entry to bring it back. Until then
the big card has the whole width, and on a phone there is no strip above it.
**Back** brings the newest of them back. ⌘Z (when you are not typing) and a toast's **Undo** undo the
last step instead; a change that cannot be undone (words sent, an answer, a server restart) says
so. The top bar counts what needs you; click it for the list beside the big card, oldest first.

Every button is also something you can say. The voice button left of the box turns voice on: say
"open all tasks", "show the dev servers", "allow", "approve the plan", and the session server picks
the same action the button would run. A line above the box says what it heard and did. Things that
cannot be taken back ask first, clicked or said: always allowing a call, running a held command,
copying a secret, restarting or stopping the dev servers, closing a task. Words typed in the box
still go straight to the session, word for word.

The mic in the box dictates. Tap it and everything you say lands in the box exactly as you said it,
across pauses, with nothing said back and no action picked (asking by voice to message the session
opens the same thing): "close everything" in the middle of a
message is part of the message. The words still being heard show under the box as you speak, and
you can type over what is there. Say "send" (or "send it", "done") to send it, "cancel" (or "stop
dictating") to drop it, and "undo that" to take back the last sentence, each only as the whole thing
you say: "send me the logs" is text. Enter or the send button sends too, Escape or Cancel drops it.
Words you typed before tapping the mic are where it starts. If the session refuses the message (it
waits on a permission, say), the text stays in the box for another try. Opening another card in the
big card ends the dictation and drops its text, with a toast saying so.

Inside a session you see its stream as Chat draws it, with the tasks it opened as cards where it
opened them, and what it waits on (a permission, a plan, a question, a blocked call, queued words) at
full width above the box, with the words that answer it ('Say "allow", "always allow" or "deny"').
The box has the model, the mode and how much of the context is used, a paperclip for files, and
send. **Show earlier** at the top of the stream reads the lines before the ones shown.

Beside the big card, one side card at a time: **Dev servers** (each server's log and link, Start,
Restart, Stop, and Fix for one that died, which asks the session to fix it), the workstream's
**Tasks** (New task adds one), **Tools** (each run starts a task), **Needs you**, and what ran beside
the session (an Agent call's line in the stream opens its transcript). Esc closes it.

When a session finishes a turn worth hearing about, the tab shows it as news ("store-front asks:
push it now?") with **Open**, once `crew server keys set genui-announce` is set too (an `anthropic`
key words the news; without it only a session's questions are news). The news goes to the last
browser that opened the tab.

A session on a machine out of reach says so, and words you send wait until it is back. While the
page has lost crew's server or the session server it says it is reconnecting and keeps what it
showed; a second tab takes the session over (the first offers **Use it here**).

On a phone the same three lines are a strip of chips above the card, side cards slide up from the bottom, logs take
the whole screen, and the phone's own back is **Back**.

## Other machines

One Voice OS can drive the sessions on other machines too, such as a VM or a second computer, over
SSH. You keep using the Voice OS on your own machine (the **main**). The other machine (a
**remote**) runs its sessions and nothing else: no page and no keys.
[The remote machine tutorial](../tutorials/3-remote-machine.md) sets one up from nothing.

1. **On the other machine:** install crew, then run `crew server remote`. It checks tmux and Claude
   Code, installs Voice OS and starts it in the background. Sign in to Claude Code there once.
2. **Check SSH:** from your machine, `ssh <host>` must log in with no password prompt (your key or
   ssh-agent, and the host key accepted once). Voice OS connects with `BatchMode=yes`, so it cannot
   answer a prompt. How the host is reached is up to you: the LAN, a VPN, or an alias in
   `~/.ssh/config`.
3. **On your machine:** `crew server machines add store-vm --name="Build box"`, or add it in Set up
   (or Chat's Settings).

The machine's page (New → its name) then lists its workstreams, with what runs there and what waits
on you; its active sessions get tabs and rows on Home like this Mac's, with the machine's name on
them. Rename a machine in Settings, or with `crew server machines rename store-vm "Build box"`; a
machine's id comes from its SSH host (`store-vm` here) and its name is what the page shows. Its dev
servers are its own, and their links are that machine's addresses.

When the link drops, the sessions there keep working. Its page shows the machine as **out of
reach** and why, and a session page on it says it is reconnecting. What you send it waits and goes
when it is back.

Each time the link connects, the machine's sessions are matched to the active set: active ones
that are stopped start, and inactive ones still running are stopped. A deactivate you made while it
was out of reach lands then. The machine's setup session is left running: Set up's chat for that
machine talks to it.

A change to your machines that could not be made (a host already connected, one ssh cannot reach,
or crew's reason when the list was not saved) shows as a notice on every screen until you dismiss
it.

A machine is either a main or a remote, never both: `crew server` refuses on a remote, and
`crew server remote` refuses on a main. Removing it in Settings (or `crew server machines rm <id>`)
stops driving a machine. Its sessions keep running there.

### Trying a branch on every machine

A remote only talks to a main on the same version, so a build from source can't meet your remotes
until it's released. `crew server dev push`, run in a crew checkout on any machine — the main or a
remote — builds that checkout's crew and Voice OS for each kind of machine you have, then puts the
same build everywhere and restarts every machine, the one you pushed from last. It runs on its own,
so it keeps going while Voice OS and your Claude session restart; `crew server dev status` shows each
machine's progress. If any copy fails, nothing is installed. `crew update` on a machine takes it back
to the release.

## Running Voice OS

| Command | What it does |
| --- | --- |
| `crew` | Starts crew's server (Set up and Voice OS) if it is not answering and opens the page, or prints the link with no browser. Safe to run any time. |
| `crew server` | Prints the server's status. |
| `crew server start` | Starts it if needed and prints the sign-in links; asks for a missing key at a terminal. |
| `crew server restart` | Stops and starts it. Use it after `crew update`; a key needs no restart. |
| `crew server stop` | Stops Voice OS **and every Claude session it runs**. Their conversations resume the next time each session starts. |
| `crew server status` | Prints `up`, `up (not answering)` or `down`, with the port and both links. |
| `crew server logs [--since=…] [--level=…] [--machine=…]` | The log of every machine, filtered and merged by time (80 lines by default). See [Reading the log](#troubleshooting). |
| `crew server debug-notes [show <n>]` | Lists your debug notes, or prints one with the log around it. |
| `crew server notes [<project>\|--all] [--since=] [--grep=] [--lines=<n>]` | Prints your notes. |
| `crew server keys` | Shows which keys are set and where (never their values). |
| `crew server keys set <soniox\|anthropic\|genui\|genui-announce>` | Sets a key from stdin, for example `pbpaste \| crew server keys set soniox`. Only Soniox is asked for. `genui` is the Voice OS tab's generative-ui browser key, `genui-announce` the server key Voice OS posts session news with, and `anthropic` words that news. |
| `crew server machines [ls\|add\|rm\|rename]` | Manages the other machines. |
| `crew server remote [status\|stop]` | Makes this machine a remote, or reports or stops it. |
| `crew server phones [ls\|add\|rm]` | Lists your phones, makes a phone's link, or revokes one. Settings → Your phone runs these. |
| `crew server tailscale [status\|serve\|off]` | Shows whether Tailscale is ready, puts Chat on your tailnet, or takes it off. |
| `crew server discord [setup\|send\|channels\|off]` | Sets up, uses or turns off posting to your Discord. |

Add `--no-open` to `start` or `restart` to skip opening the browser. `--json` gives
machine-readable output. [Every crew command](../commands.md#crew-server) has the details.

**A restart keeps your place.** Voice OS remembers the screen you were on and returns to it. For
another machine's session, it waits up to a minute for that machine to reconnect. Open pages
reconnect by themselves. Session streams are rebuilt from Claude Code's own transcripts. Active
sessions start again and resume their conversations, another machine's once its link is up; nothing
resumes mid-task, so they sit idle until you write to them. Inactive sessions stay stopped.

> A restart ends every running Claude session, even one that is in the middle of work. `crew kill`
> and `crew dev stop` without a workstream stop dev servers only: the server runs in its own
> tmux session (`crew-server`), which they leave alone.

**Updating.** `crew update` also updates Voice OS to the matching version, but never restarts it,
because that would end your sessions. It says so when an update is waiting. Run
`crew server restart` when you are ready. A remote picks up the new version on its next connect,
at once; a session at work there is cut off and resumes on the new release. You don't have to update
a remote yourself: when one runs an older release than this Voice OS, Voice OS runs `crew update`
there over SSH and reconnects; Settings says "Updating …" while that runs, and Set up shows a command
that machine's crew can't run yet as "Build box runs crew X — it updates from this Mac". A remote on a
*newer* release is never downgraded; Settings tells you to update this machine instead.

**From 7.x to 8.0.** crew moves its records to the new words on its own the first time the server
starts on 8.0, with a backup first (`crew ls backups`, `crew restore` to go back). Voice OS then
says once what changed: worktrees are workstreams, workspaces are projects, and what one session
had queued for another, or a work ask waiting on your OK, did not carry over. Sessions open a task
for that now. Your top bar's groups come along unchanged.

## Where state lives

| Path | What |
| --- | --- |
| `~/.config/crew-voiceos/soniox.key` | The dictation key, readable by you only (0600). `genui.key`, `genui-announce.key` and `anthropic.key` beside it are the Voice OS tab's, all optional. |
| `~/.crew/bin/voiceos` | The Voice OS binary, with a `.version` stamp beside it. |
| `~/.crew/voiceos/token` | The sign-in token (0600). Deleting it and restarting signs every browser out. |
| `~/.crew/voiceos/state.json` | The port and pid crew tracks, and each machine's last status. |
| `~/.crew/voiceos/sessions.json` | Which Claude Code conversation each session resumes. There is no time limit: a session keeps its conversation until you clear it or Claude Code no longer has it. |
| `~/.crew/voiceos/view.json` | The screen you were on, restored after a restart (one saved by an earlier release opens as Home, or the machine's page for a machine's grid). |
| `~/.crew/voiceos/active.json`, `names.json`, `modes.json`, `groups.json` | Your active sessions, session names, each session's permission mode and the top bar's groups (with the one open; a 7.x file loads as it is). An older `pinned.json` is read once, when `active.json` does not exist yet. |
| `~/.crew/voiceos/notes/` | Your notes from earlier releases, one Markdown file per project. |
| `~/.crew/tasks/`, `~/.crew/tools.json` | crew's own records of the tasks and tools Voice OS shows (`crew task ls`, `crew tool ls`). Each task's scratch copy is under `~/.crew/tasks/scratch/`. |
| `~/.crew/voiceos/media/` | Images sessions showed, kept for 30 days. |
| `~/.crew/voiceos/attachments/` | Files you attached, kept for 30 days. |
| `~/.crew/voiceos/machines.json` | The other machines. |
| `~/.crew/voiceos/discord.json`, `~/.config/crew-voiceos/discord.key` | Where Discord messages go, and the bot's token. |
| `~/.crew/voiceos/phones.json` | Your phones, each with a hash of its key (the key itself is only in the phone's link). |
| `~/.crew/voiceos/phones-seen.json` | When Voice OS last saw each phone, and what kind it is. |
| `~/.crew/voiceos/tailscale.json` | Where Chat is on your tailnet, while `crew server tailscale serve` shares it. |
| `~/.crew/voiceos/logs/voiceos.log` | The log, rotated into `.1` … `.5` (`crew server logs`). |
| `~/.crew/voiceos/logs/debug-notes.jsonl` | Debug notes (`crew server debug-notes`). |
| `~/.crew/voiceos/remote/` | A remote's own daemon state, socket and log. |

The conversations themselves are Claude Code's, stored where Claude Code keeps them.

## Troubleshooting

**The mic is greyed out.** Dictation needs the Soniox key: set it in Settings → Keys, or with
`pbpaste | crew server keys set soniox`, and it works from the next press, with no restart. If Soniox
rejects the key, check it in your Soniox account.

**The page says "Microphone blocked."** Allow the microphone for the page in the browser's site
settings. Browsers give the microphone only to `localhost` or HTTPS pages: on another device, use
the HTTPS proxy link after `crew dev proxy trust` on that device, or Tailscale. On macOS, also check
System Settings → Privacy & Security → Microphone for your browser.

**A session never starts, or stops at once with an error.** Usually Claude Code is not signed in
on this machine: sessions run on your Claude Code login, and Voice OS removes `ANTHROPIC_API_KEY`
from their environment, so a key in your shell does not count. The page shows Claude Code's own
error, as a **Stopped: …** line or as the session's reply. Run `claude` once in a terminal, sign
in, then send the session something again.

**"This browser has no Voice OS session."** The sign-in cookie is missing. Run `crew server` and
open the link it prints.

**`crew server status` says `up (not answering)`.** The tmux session exists but Voice OS does not
answer. Run `crew server` to relaunch it, and `crew server logs` to see why it stopped answering.

**"Voice OS needs a few things first."** tmux or `claude` is missing, or not on the PATH of the
shell you ran crew from. Install what it names (`crew doctor --install`), or point
`VOICEOS_CLAUDE_BIN` at your `claude`.

**The page says it is reconnecting.** It lost its connection, usually because the server restarted
or stopped. It reconnects by itself. If it doesn't, run `crew` in a terminal to start it again.

**A machine says "out of reach" or "needs a fix"** (on its page, in Settings, or in Set up's machine
picker). It shows the reason. The common ones:

| It says | Fix |
| --- | --- |
| Its host key is not trusted yet | Run `ssh <host>` once in a terminal and accept the key. |
| SSH refused the login | Check your key and that ssh-agent has it (`ssh-add -l`). |
| crew is not installed there | Install crew on that machine, then run `crew server remote`. |
| Its Voice OS did not start | Run `crew server remote` there, then `crew server remote status`. |
| Missing on that machine: tmux, claude | Install them there (`crew doctor --install`). |
| That machine runs Voice OS as a main | Run `crew server stop` there, then `crew server remote`. |
| Host … not found | Check the host name or your `~/.ssh/config` alias. |

**It did the wrong thing.** Type `/debug` and what happened right away. Then
`crew server debug-notes` finds it and `crew server debug-notes show <n>` prints it with the log
around it. `crew debug --tail=20` shows what crew itself ran (starts, stops, key checks).

**Reading the log.** `crew server logs` reads the log of every machine at once and merges it by
time, newest 80 lines. Narrow it down:

- `--since=10m`, `--since=10:02 --until=10:05`, or an ISO time. Times are yours; crew converts
  them for every machine.
- `--level=warn` (warn and error), `--cat=router,sessions`, `--grep=signals` (any case).
- `--machine=vm1` or `--exclude=vm2`; `--machine=main` reads the main alone, without SSH.
- `--lines=200` for more, `--json` for a document.

On the main, crew asks each remote over SSH, even while Voice OS is down. A machine that does not
answer is named on stderr (`! vm2 (build box) unreachable: …`) and the others still print. One on
an older crew says `run crew update there`. On a remote, crew asks the main through the link; with
the main away you get that machine's own log and a warning. The log rotates at 20 MB and keeps
five older files (`voiceos.log.1` … `.5`); `crew server logs` reads them all.

## Privacy and cost

**What leaves your machine:**

- **Audio** goes to Soniox for speech-to-text while you dictate, and only then.
- **Your Claude Code sessions** talk to Anthropic as Claude Code always does, on your login. When
  one session asks another, the copy that answers is a short Claude Code run of its own on the same
  login. See [Sessions asking each other](#sessions-asking-each-other).
- **Discord** gets only what a session posts when you ask it to.

Voice OS itself makes no Anthropic API calls.

**What stays on your machine:** everything under `~/.crew/voiceos/` (see
[Where state lives](#where-state-lives)). The log records what you sent and where it went, so treat
it as private. Voice OS does not record audio. The one exception is a contributor debug switch
(`VOICEOS_DEBUG_AUDIO=1`, see the [Voice OS README](../../voiceos/README.md)), which is off unless
you run Voice OS from source with it set.

**Who can open the page:** Voice OS listens on `127.0.0.1` only. Other devices reach it through
crew's dev proxy or Tailscale, and every request needs the sign-in cookie, which is set only by the
link that carries your token, or a phone's own link.

**Cost:**

- **Claude Code sessions** use your Claude plan like any other Claude Code session. The top bar
  shows your usage. Each session page shows a cost: the figure Claude Code reports for the
  session's turns. On a Claude subscription that is an API-price estimate, not a bill.
- **Soniox** bills dictation by audio time, only while you dictate
  ([Soniox pricing](https://soniox.com/pricing)).

More: [how crew works](../concepts.md) · [every crew command](../commands.md) ·
[the remote machine tutorial](../tutorials/3-remote-machine.md) · [how Voice OS is built](../../voiceos/README.md)
