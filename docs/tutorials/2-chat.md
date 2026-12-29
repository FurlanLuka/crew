# Working in Chat

In [the first tutorial](1-install-and-first-worktree.md) you made the `store/main` workstream with
store-front and store-api, and then [a second
workstream](1-install-and-first-worktree.md#a-second-workstream), `store/wrk1`. Both run their dev servers
on their own ports. This one is about the rest of Chat, where each of those workstreams gets its
own Claude Code session, its main session, and you work with them by typing, clicking or talking. We'll fix
a real bug in store-api along the way. Your own repos work the same way.

Everything here is covered in more depth in [the Chat guide](../guides/chat.md), and the
page's `/` commands and what you can say are listed in [Chat commands](../guides/chat-commands.md).

## Keys, if you want to talk

Chat needs no keys to run. The sessions run on your Claude Code login, and you type to them. Keys are for
your voice: a Soniox key turns on the mic in the box, which writes down what you say, and a Jev and an
Anthropic key beside it let you talk to the page itself ("open the tasks", "allow"). Each service bills you
directly. Add them in Settings → **Voice** whenever you like; [Voice keys](../guides/chat.md#voice-keys)
says what each does and where it comes from. The rest of this works without any.

## Opening Chat and activating the workstreams

Run `crew` and the page opens on Home: what you can do on the left, what needs you on the right. Press
the crew mark at the top left, or **Sessions** beside it, for the list of sessions.

Setup and `store/main` run so far, because only **active** sessions have a Claude and the first run
activated that one. Activating a
workstream starts its main session in that workstream's checkout, with crew's orientation prompt. Press
**Start a session** under the list: it asks which machine when you have more than one, then lists the
workstreams there that aren't active. Activate `store/wrk1`.

![Start a session beside the Sessions list: pick a machine first, This Mac or Build box](../images/chat/start-session.png)

## The page

One big card in the middle holds what you're working on: a session, a task, or a list. The sidebar
at the left has every active session, always in the same place, with a line on what it's doing and its tasks under it. Beside the big card there's
room for one more: the session's dev servers, its tasks, its tools. Esc closes that one.

![The Sessions list: store/main and store/wrk1 on This Mac, and store/main on Build box, each with Open](../images/chat/sessions.png)

**Sessions** lists what's active, from every machine. **Open** on a row opens the session. The top bar counts
what needs you; click it for the list.

## Giving a session a name

`store/wrk1` says little about what it is doing. Click its row in Sessions (not **Open**) and its details
show beside the list. Give it a name such as "search work", and that replaces the ref everywhere on the
page. Names are the page's own and change nothing in crew or git; an empty name brings the ref back. **Color**,
at the top of a session, gives it a faint tint in the sidebar. I'll keep `store/main` as it is for the rest of this.

## Typing and dictating

Text typed in a session's box goes straight to that session, as if you typed it into Claude Code. Nothing
reads it on the way, and words never go to a session you are not looking at.

The mic in the box is dictation. Click it and talk for as long as you like: the words land in the box, you
fix what it misheard, and press Enter. With all three keys you can also just talk: a request such as "dev
servers" does what the button does, and anything else goes to the session on screen as you finish the
sentence.

## Fixing the search bug

Here is the bug. On store-front, searching for "Mug" finds both mugs, and "mug" finds nothing.
Open `store/main` and type (or say):

> Find out why searching for mug shows nothing.

The words go to `store/main` exactly as you wrote them. The session knows it is in a crew workstream, so it
reads the API's log through crew rather than guessing, and finds the line `search q='mug' -> 0 products`
next to `q='Mug' -> 2 products`. From there it opens `app/catalog.py` in store-api, where `search` compares
`query in product.name`, which is case sensitive, and proposes to compare both sides lowercased. Each of its
messages opens with a short line that says where it stands, and the stream shows the diff.

Sessions start in **Auto** mode, so reading files and running the tests go ahead on their own. When it wants
something Claude Code judges risky, or when you've put it in Ask mode, it asks.

### Questions and approvals

When a session asks you something, it is docked above the text box as a card: a title that asks,
what you're judging, and the answers on the right.

![store/wrk1's question docked above the text box: where the worker should pick up the order emails, with three options as rows and Something else…](../images/chat/question.png)

Click an answer, or pick **Something else…** and write your own: "no, keep the exact match for SKUs".
The text box below waits meanwhile: words typed there go once the card is answered. A
question waiting on another session is counted in the top bar and listed under **Needs you**.

A permission reads the same way: what it wants to run, why, and **Allow**, **Deny** or **Deny and
say why…** (plus **Always allow …** when Claude Code suggests a rule).

![store/main asking to run uv run alembic upgrade head, with Deny and say why…, Deny and Allow, docked above the text box](../images/chat/permission.png)

In Auto mode, a call Claude Code blocks comes as a card too. **Allow once** lets that one call through and
auto mode is back for the next one; **Leave it blocked** lets the session carry on without it.

![store/wrk1's blocked call to make deploy-staging docked above the text box, and an "Allowed once" line in the stream](../images/chat/approval.png)

For the fix, type "yes, go ahead" when it asks to apply the change. Then try "mug" on store-front's
URL: both mugs show up. That's the whole loop, and you never left the page.

### Asking while it works

While a session works, what you send waits in its queue above the box, with **Send now** to send it at
once and **Take back**. Start with "by the way" to ask aside
instead: a throwaway copy of its conversation answers beside the work, without stopping it.

## Modes, model and context

In the text box are two chips and a meter.

![The text box: the Opus 5.5 · 1M model chip, the auto mode chip and the context meter at 41%, then the paperclip, the mic and send](../images/tutorials/composer-chips.png)

One chip is the session's permission mode. **Auto** is the default: routine work runs and Claude Code's
classifier blocks what looks risky. **Plan** plans and changes nothing; approving the plan puts it back in
the mode it had. **Ask** brings every permission to you as a card, like Claude Code in a terminal. **Skip
permissions** runs everything unchecked. Pick one from the chip or type `/mode plan`. The mode sticks per
session, across restarts. Questions and plans come to you in every mode.

The other is the model ("Opus 5.5 · 1M"). Tap it to pick the model for the next turn, the
same as `/model`. The list is the one the session's Claude Code offers your account, so a new model
shows up there without a crew update.

The meter says how full the context is ("41%"). It turns amber as Claude Code nears
compacting on its own and red just before it does. Tap it for **Compact** or **Clear**; both ask you
to confirm first.

![The context meter's menu: Compact, summarize the conversation so far, and Clear, start a fresh conversation](../images/tutorials/context-menu.png)

## Attachments

To hand a session a screenshot or a log, paste it, drop it on the page or use the paperclip. Each
file becomes a chip above the box and goes with the next words you send that session.
Up to 20 MB each, ten at a time; a session on another machine gets its own copy.

![Two files waiting above the box, cors-error.log and search-spec.pdf with their sizes](../images/chat/attachments.png)

## Debug notes

A **debug note** is for when Chat itself gets something wrong: a card that stayed after you
answered it, a stream that stopped updating. Type `/debug the plan card stayed after I approved it`
right away. It saves a snapshot of the moment, and `crew server debug-notes show <n>` prints it with
the log around it, so the problem can be traced later. Include them if you report a bug.

## Plain sessions

Not everything is in a repo. **Start a session** also makes a plain one: pick the machine, a folder (home when
you name none) and a name. It is a plain Claude conversation there, no crew instructions and no dev servers,
active at once. **Remove** in its details drops it and leaves the folder alone. Underneath, a plain session is
a folder workstream of the project `chat`, so it can have tasks too.

## Tasks

While `store/main` works on search, the cart rounds totals wrong in euros. That doesn't need its own
workstream, it needs a task. Open **Tasks** beside the session, press **New task** and give it a name and
what you know. A task is saved as a note until you start it, numbered in its workstream: this one is
`store/main#1`, task 1.

Open it and write to it to start it. An agent works on it in its own scratch copy of the workstream's
repos, a git worktree of each on a branch of its own, with no install and no ports: servers stay
with the main session. When it's done it says so in its status, and hands its work over to
`store/main` when you ask it to. Closing the task trashes the copy and deletes its branch, keeping
one that isn't merged yet. A task opened from
another workstream reports back there when it closes.

![The Tasks card beside store/main: one done, one working and one not started, each with Close, then New task and Show closed](../images/chat/tasks.png)

**Tools**, beside Tasks, are prompts you saved. **Add a tool** asks for its name and what it sends, say
"Tighten the tests" with what that means to you, and each tool runs here, in the main session, or in a new
task.

## Sessions asking each other

Sessions can reach each other in two ways: they ask, and they open tasks. Tell `store/wrk1` "ask store main
how it fixed the search" and it asks: a read-only copy of `store/main` answers from what that session knows
and its files, without interrupting it. Work goes as a task, never as an ask, and a session asking for a
secret always asks you first. Each request is a card in the asking session's stream, with where it stands
and what came back.

![An ask card in store/main's stream: it asked store/wrk1 which image URLs the order confirmation email uses, answered in 12s, with the answer and the files it read](../images/tutorials/ask-cards.png)

## The phone

The same page works on a phone, laid out for its screen. A phone signs in with a code (Settings → **Phone and
tablet**). [Tutorial 4](4-from-anywhere.md#on-a-phone) walks through it.

![store/main on a phone: its stream adding a search box to the catalog with a diff, and the box at the bottom](../images/chat/phone-session.png)

## Next

That's a day's work on one machine. [Tutorial 3](3-remote-machine.md) adds a second one, a
build box over SSH, whose sessions show up on the same page next to these.
