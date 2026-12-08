# Working in Chat

In [the first tutorial](1-install-and-first-worktree.md) you made the `store/main` workstream with
store-front and store-api, and then
[a second workstream](1-install-and-first-worktree.md#a-second-workstream), `store/wrk1`. Both run
their dev servers on their own ports. This one is about Chat, the tab of crew's page
where each of those workstreams gets its own Claude Code session, its main session, and you work
with them by typing (or dictating into the box) and clicking. We'll fix a real bug in store-api along the way. Your own repos work the same
way.

Everything here is covered in more depth in [the Chat guide](../guides/chat.md), and the
page's `/` commands are listed in [Chat and Voice OS commands](../guides/voice-os-commands.md).
To work with the same sessions by voice instead, see [the Voice OS guide](../guides/voice-os.md).

## The dictation key

Chat needs no keys to run. The sessions run on your Claude Code login, and you type to them.
The one key is for dictation, the mic in the box that turns what you say into text: a Soniox key,
from your Soniox account at [soniox.com](https://soniox.com), billed by audio time while you
dictate. Without it the mic is greyed out and a notice points at Settings → Keys, where you paste
it; crew checks it with Soniox before saving it, and a rejected one stays in red with the reason.
The key is kept in `~/.config/crew-voiceos/`, readable by you only, and a key saved while the
server runs works from your next dictation, no restart.

## Opening Chat and activating the workstreams

Run `crew` and the page opens on **Home**. Pick **Chat**.

Nothing runs yet, because only **active** sessions have a Claude. An inactive workstream has no
Claude process; activating one starts its main session in that workstream's
checkout, with crew's orientation prompt, and gives it a tab. Open **New → Activate a workstream**
(or the same button on Home). That page lists every workstream on the machine under its project,
and each row has **Activate**. Activate `store/main` and `store/wrk1`.

![All machines: This Mac and Build box, each with its plain sessions and its store worktrees, all active with Open](../images/voice-os/activate.png)

## Home

Chat opens on Home from now on. On the left is one row per active session, from every machine,
each with what it is doing. Whatever waits on you comes first, tinted, with **Answer**. On the
right is a card per machine with what it holds.

![Home: store/wrk1 waiting on you first with Answer, store/main running on This Mac and on Build box, store/wrk2 waiting for Lab box, and a card for each machine](../images/voice-os/active.png)

The bar along the top has a tab for each active session with a state dot. Drag a tab to reorder it,
and Home's list follows the bar's order.

## Giving a session a name

`store/wrk1` says little about what it is doing. Click **Rename** on a session's header, type a
name such as "search work" and press Enter. The name replaces the ref everywhere on the page. Names are the page's own and change nothing in
crew or git; an empty name brings the ref back. I'll keep `store/main` as it is for the rest of this.

## Typing and dictating

Text typed on a session page goes straight to that session, as if you typed it into Claude Code.
Nothing reads it on the way: off a session's page the box only takes `/` commands, and words never
go to a session you are not looking at.

The mic at the right of the box is dictation. Click it, talk for as long as you like, and the words
show live after what you had typed; **Done** puts them in the box, **Discard** throws them away.
Nothing you say is sent by itself: you read it, fix what it misheard, and press Enter.

## Fixing the search bug

Here is the bug. On store-front, searching for "Mug" finds both mugs, and "mug" finds nothing.
Open `store/main` and type (or dictate):

> Find out why searching for mug shows nothing.

The words go to `store/main` exactly as you wrote them. The session knows it is in a crew workstream,
so it reads the API's log through crew rather than guessing, and finds the line `search q='mug' -> 0 products` next to `q='Mug' -> 2 products`. From there it
opens `app/catalog.py` in store-api, where `search` compares `query in product.name`, which is case
sensitive, and proposes to compare both sides lowercased. Each of its messages opens with a short
line that says where it stands, and the stream shows the diff.

Sessions start in **Auto** mode, so reading files and running the tests go ahead on their own. When it wants something
Claude Code judges risky, or when you've put it in Ask mode, it asks.

### Questions and approvals

When a session asks you something, it is docked above the text box as a card: a title that asks,
what you're judging, and the answers on the right.

![store/wrk1's question docked above the text box: where the worker should pick up the order emails, with three options as rows and Something else…](../images/voice-os/question.png)

Click an answer, or pick **Something else…** and write your own: "no, keep the exact match for SKUs".
The text box below waits meanwhile: words typed there go once the card is answered. A
question waiting on another session shows on Home first, tinted, with **Answer**.

![Home: store/wrk1 asks where the worker should pick up the order emails, so it sits first and tinted with Answer ringed, the store/main sessions under it](../images/voice-os/answer.png)

A permission reads the same way: what it wants to run, why, and **Allow**, **Deny** or **Deny and
say why…** (plus **Always allow …** when Claude Code suggests a rule).

![store/main asking to run uv run alembic upgrade head, with Deny and say why…, Deny and Allow, docked above the text box](../images/voice-os/permission.png)

In Auto mode, a call Claude Code blocks comes as a card with a red dot. **Allow once** lets that one call through and auto mode is back for the next one; **Leave it blocked** lets
the session carry on without it.

![store/wrk1's blocked call to make deploy-staging docked above the text box, and an "Allowed once" line in the stream](../images/voice-os/approval.png)

For the fix, type "yes, go ahead" when it asks to apply the change. Then try "mug" on store-front's
URL: both mugs show up. That's the whole loop, and you never left the page.

### Asking while it works

While a session works, what you send waits in its queue, shown as **1 queued** in the box, with **▲
now** to send it at once and **✕ cancel** to take it back. Start with "by the way" to ask aside
instead: a throwaway copy of its conversation answers beside the work, without stopping it.

## Modes, model and context

Left of the text box are two chips, and right of it a meter.

![The composer: the Auto mode chip and the Opus 5.5 · 1M model chip left of the text box, and the context meter at 412k / 1M on the right](../images/tutorials/composer-chips.png)

The first chip is the session's permission mode. **Auto** is the default: routine work runs and
Claude Code's classifier blocks what looks risky. **Plan** plans and changes nothing; approving the
plan puts it back in the mode it had. **Ask** brings every permission to you as a card, like Claude
Code in a terminal. **Skip permissions** runs everything unchecked. Pick one from the chip or type `/mode plan`. The mode sticks per session, across restarts. Questions and plans come to
you in every mode.

The second chip is the model ("Opus 5.5 · 1M"). Tap it to pick the model for the next turn, the
same as `/model`. The list is the one the session's Claude Code offers your account, so a new model
shows up there without a crew update.

The meter says how full the context is ("42k / 200k"). It turns amber as Claude Code nears
compacting on its own and red just before it does. Tap it for **Compact** or **Clear**; both ask you
to confirm first.

![The context meter's menu: Compact, summarize the conversation so far, and Clear, start a fresh conversation](../images/tutorials/context-menu.png)

## Attachments

To hand a session a screenshot or a log, paste it, drop it on the page or use the paperclip. Each
file becomes a chip above the box and goes with the next words you send that session.
Up to 20 MB each, ten at a time; a session on another machine gets its own copy.

![Two files waiting above the box, cors-error.log and search-spec.pdf with their sizes, and the paperclip ringed](../images/voice-os/attachments.png)

## Debug notes

A **debug note** is for when Chat itself gets something wrong: a card that stayed after you
answered it, a stream that stopped updating. Type `/debug the plan card stayed after I approved it`
right away. It saves a snapshot of the moment, and `crew server debug-notes show <n>` prints it with
the log around it, so the problem can be traced later. Include them if you report a bug.

## Plain sessions

Not everything is in a repo. **New → New session** opens a dialog: the machine, a folder (home when
you name none) and a name. It starts a plain Claude conversation there, no crew instructions and no
dev servers, active at once. **Remove** on its page drops it and leaves the folder alone. Underneath, a plain session is a folder
workstream of the project `chat`, so it can have tasks too.

![The New session dialog over Home: This Mac picked over Build box, ~/notes as the folder, research as the name, and Start session](../images/voice-os/new-session.png)

## Tasks

While `store/main` works on search, the cart rounds totals wrong in euros. That doesn't need its
own workstream, it needs a task. Press **+** by Tasks in the workstream's side panel and give it a title and what you know. A task is saved as a
note until you start it, numbered in its workstream: this one is `store/main#1`, task 1.

Open it and write to it to start it. An agent works on it in its own scratch copy of the workstream's
repos, a git worktree of each on a branch of its own, with no install and no ports: servers stay
with the main session. When it's done it says so in its status, and hands its work over to
`store/main` when you ask it to. Closing the task trashes the copy and deletes its branch, keeping
one that isn't merged yet. A task opened from
another workstream reports back there when it closes.

The side panel also has **Tools**, prompts you saved on a button. **Add a tool** asks for the name
on the button and what it sends, say "Tighten the tests" with what that means to you, and each tool
runs here, in the main session, or in a new task.

## Sessions asking each other

Sessions can reach each other in two ways: they ask, and they open tasks. Tell `store/wrk1` "ask
store main how it fixed the search" and
it asks: a read-only copy of `store/main` answers from what that session knows and its files,
without interrupting it. Work goes as a task, never as an ask, and a session asking for a secret always asks you first. Each request is a card in the
asking session's stream, with where it stands and what came back.

![An ask card in store/main's stream: it asked store/wrk1 which image URLs the order confirmation email uses, answered in 12s, with the answer and the files it read](../images/tutorials/ask-cards.png)

## The phone

Chat has a phone layout too. Settings → **Your phone** shows a QR code: scan it, save the page
to the home screen, and it opens like an app, signed in ([tutorial 4](4-from-anywhere.md#on-a-phone)
walks through it).

![store/main on a phone: back, the name and ⋯ at the top, the stream adding a search box to the catalog with a diff of CatalogPage.tsx, and the box at the bottom](../images/voice-os/phone.png)

## Next

Home's third card, **Voice OS**, opens the same sessions for speaking and clicking instead of
typing; it needs keys of its own, and [its guide](../guides/voice-os.md) says how to set it up.

That's a day's work on one machine. [Tutorial 3](3-remote-machine.md) adds a second one, a
build box over SSH, whose sessions show up on the same page next to these.
