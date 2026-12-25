# Chat and Voice OS commands

Chat has no spoken commands. There is no router deciding what your words mean there: what you type
goes to the session on your screen, and everything else is a click or one of the page's own `/`
commands. The [Voice OS tab](#what-you-say-in-the-voice-os-tab) is the other way in: there you speak
or click, and crew picks the action. This page lists both, and where each action lives
in Chat. For the bigger picture, read [the Chat guide](chat.md) and [the Voice OS guide](voice-os.md).

## Contents

- [What you type](#what-you-type)
- [The / menu](#the--menu)
- [The page's own / commands](#the-pages-own--commands)
- [Where each action is in Chat](#where-each-action-is-in-chat)
- [What you say in the Voice OS tab](#what-you-say-in-the-voice-os-tab)

## What you type

Typed text goes to the session on screen, word for word, as if you had typed it into Claude Code.
Off a session's screen (Home, a machine's page, Settings) there is no session to write to: the box
takes `/` commands there, and other words stay in it with **Open a session to send it**.

- **A working session** queues what you send behind its current turn. Start with "by the way" (or
  "btw") to ask aside instead: a throwaway fork of its conversation answers beside the work, with
  every tool denied. A question the fork cannot answer beside the work is queued after it, and one
  that would change the work asks you first: "Stop and switch to this?", **Switch now** or **After this**.
- **A session waiting on a question, plan, permission, held `/clear` or `/compact`** is answered
  with its buttons: your words stay in the box with **Answer it with the buttons above**, and go
  once it is answered. A "by the way" still goes, answered aside.
- **An inactive session** has no box, only **Activate**.
- **A task** runs when you write to it, though it is never active.
- **Dictation** (the mic in the box) never sends anything: the words land in the box, verbatim, for
  you to edit and send.

## The / menu

Type `/` at the start of the box, in a session in Chat or Voice OS or in Set up's chat, and a menu opens. The session's
own commands come first: Claude Code's built-ins that work here, your project and user commands,
skills and plugin commands, each with its description. The page's own come after them, under **Chat** or **Voice OS**. Typing
narrows the list, the arrow keys move, Enter or Tab picks and Esc closes. Picking one of Claude's
fills it in so you can add to it (`/review the auth change`), and it goes to the session as words.
One of the page's own of the same name hides the session's.

`/clear` and `/compact` are Claude's, but they wait for your yes first (**Clear** or **Compact**,
or **Keep it**).

## The page's own / commands

Chat and Voice OS both have these. They run on the page and never reach Claude.

| Command | What it does |
| --- | --- |
| `/reload-plugins [force]` | Reloads the session's plugins and says what changed in its stream. When the reload would change the session's tools and throw away its cached context it holds and tells you; `force` reloads anyway. |
| `/reload-skills` | Reloads the session's skills. |
| `/model <opus\|sonnet\|haiku\|model id>` | Switches the session's model for its next turn, as the model chip does. |
| `/mode <auto\|plan\|ask\|skip>` | Switches the session's permission mode, as the mode chip does. |
| `/stop` | Stops the session's turn. The session stays open. |
| `/debug <what went wrong>` | Saves a debug note with a snapshot of what the page shows now (`crew server debug-notes` reads it). Works anywhere, with or without a session. |
| `/update` | Installs the latest crew on the main machine, whichever box you type it in, and offers to restart crew's server; it never restarts on its own. Other machines update from the main on their next connect. |
| `/restart` | Restarts crew's server. |

The first five need a session on screen (Set up's chat counts); without one the page says "Open a
session to use /…". A command typed wrong shows how to type it instead of going anywhere.

## Where each action is in Chat

| To | On the page |
| --- | --- |
| Activate a workstream | **Activate** on its row on a machine's page, on an inactive session's page, or **New → Activate a workstream**. |
| Deactivate a session | **Deactivate** in the session's header (⋯ on a phone). |
| Name a session | **Rename** in the session's header, or Settings → Names. |
| Name a machine | Settings → Machines, or `crew server machines rename <id> "<name>"`. |
| Start a plain session | **New session** on Home, in the New menu or on a machine's page. **Remove** on its page stops it and drops it. |
| Switch the permission mode | The chip left of the box, or `/mode`. |
| Switch the model | The model chip, or `/model`. |
| Compact or clear the context | The context meter right of the box, or `/compact` and `/clear`. |
| Stop the current turn | **Stop turn** in the session's header while it works (under ⋯ on a phone), or `/stop`. |
| Send a queued message now, or take it back | **N queued** above the box: **▲ now** and **✕ cancel** on each. |
| Answer a question, plan or permission | The card docked above the box, or type the answer. |
| Let a blocked call through once | **Allow once** on the "Auto mode blocked this" card. |
| Make, open, hand over or close a task | The workstream's side: **+** by Tasks, then the task's own screen. `crew task …` does the same. |
| Run a saved tool | Its button under Tools on the workstream's side. `crew tool …` makes and edits them. |
| Start, stop or restart dev servers, read a log | The dev servers list on the session's side. |
| Have Claude fix a dev server that died | **Fix …** on the offer that appears when one dies. |
| Open a doc a session made | Its card in the stream. |
| Leave a debug note | `/debug <what went wrong>`. |
| Group tabs | Drag a tab onto another tab, or right-click (long-press) a tab. |
| Read your notes | `crew server notes` in a terminal; the page has no notes view. |

## What you say in the Voice OS tab

In the [Voice OS tab](voice-os.md) every button is also something you can say, and what you say is
matched to the buttons on screen, so the words below are examples rather than a fixed grammar: say
it your way and crew picks the same action the button would run. A line above the box
says what it heard and what it did; `crew server logs --cat=os-turn` has every turn, with what
was picked and how sure it was (a message, said or dictated, only by its length).

| Say | What happens |
| --- | --- |
| "show all tasks", "all the tasks" | The big card shows every task, across workstreams. |
| "show all sessions", "my sessions" | The big card lists the sessions. |
| "show the work group", "open my personal sessions" | The big card lists that group's sessions alone. |
| "dev servers", "show me the dev servers", "open the dev servers" | The session's dev servers open beside the big card. |
| "show tasks", "what are the tasks" | The workstream's tasks open beside it. |
| "open tools", "show the tools" | The saved tools open beside it. |
| "run the review tool" | With the tools open, asks, then runs it as a new task; "run the review tool in the main session" sends it to that session instead. |
| "delete the review tool" | Asks first, then deletes it. Adding and editing one is typed. |
| "what needs me" | The Needs you card opens beside it. |
| "show all the agents", "what agents are running" | Every sub-agent running now, in every session, opens beside it. |
| "open store-front", "open signals", "open the checkout task" | Opens that session or task in the big card. A workstream's name alone never finds its tasks; "open the first one" picks from a list on screen. |
| "close this" | Closes the card in play. |
| "go back" | Brings back the newest entry on the rail. |
| "allow" | Allows the permission it asks for, this once. |
| "deny", or "deny, use the staging database instead" | Denies it; anything after "deny" is your reason, sent word for word. "deny" alone denies with no reason. |
| "approve the plan" | Approves the plan; "reject the plan, keep the old schema" sends it back with your words. |
| "yes" / "no" | Answers a held command, a redirect or a confirmation the tab asked ("Close store-front#3?"). |
| "stop it", "stop" | Stops the session's turn. |
| "new task: fix the cart totals", "create a task to fix the cart totals" | Asks "Add a task to store-front: fix the cart totals?", and "yes" adds it to the workstream on screen. It is not started. |
| "I want to create a new task" | Asks "What should the task be called?": the next thing you say is its name. "never mind" drops it. |
| "add a task to store-api to backfill the payments" | The same, in the workstream you name, from any screen. |
| "close task 4", "close the checkout retry task" | Opens the Close tasks card, which asks first: "Close task #4 Checkout retry? Its copy goes to the trash; its branch is kept if unmerged." "yes" closes it, "no" keeps it, and the tasks are back. A task's number is its own (#4), never its place in the list; from All tasks, a number two workstreams share asks which one. |
| "close all handed-over tasks", "close the done ones", "close all tasks older than yesterday", "delete tasks older than a week", "close them all" | The same card, for every open task the words match in the workstream on screen: by status (handed over, done, not started, needs you, working, all open) and age (made before "yesterday", "a week", "3 days", a date). It asks with the count and the numbers, "Close 5 tasks (#2, #4, #7, #9, #11)?", and "yes" closes each one in turn, then says how many closed and which were refused and why. |
| "close all done tasks in store-front", "close all handed-over tasks everywhere" | The same, in the workstream you name or in every workstream. |
| "show closed tasks" | The tasks closed in the last 7 days open beside, newest first. "reopen the cart banner task" reopens one; it waits until you start it. |
| "task details", "what is this task about" | On a task: where it stands, its facts and what it is about, beside it. |
| "restart it" | On a session whose Claude stopped: starts it again. |
| "activate checkout api on studio-mini", "deactivate signals" | Opens a card that asks, "Activate checkout-api on studio-mini?"; "yes" does it. When more than one session has that name it lists them to pick from. |
| "rename signals to billing", "put signals in work" | The same: it asks, then renames the session or moves it to that group. |
| "start a session", "start a session called research on studio-mini" | Opens Start a session: the machine first, then an inactive session to activate or a new plain one. |
| "details of store-front" | From the Sessions list: its name, its group and whether it is active, beside the list. "call it billing" or "deactivate it" then act on that one. |
| "show the settings", "show the voice keys", "show the code for my phone" | Opens Settings, or one of its cards. Saving a key, making a code and revoking a device are clicks. |
| "what can I say" | Opens What you can say, with examples. |
| "stop listening" | Voice stays on, but nothing you say does anything or is sent, until "listen". Say either on its own. |
| "listen", "start listening" | Hears you again. |
| "dictation", "command dictation" | Starts a message in the session's box (see below). |
| "what is it doing?", "what did it say?" | Answered aloud from the session's state and its last spoken lines. |
| Anything else, with a session or task on screen | Goes to that session word for word, as you finish the sentence. |

A task is made only when you ask for one: "new task", "add a task", "create a task". Anything else said
with a session on screen is for that session, even when it sounds like work.

Delete and close are the same thing for a task: crew keeps no hard delete. Closing trashes the task's
copy of the repos and deletes its branch only when it is merged, so unmerged work stays reachable.
"close this" still closes the card in play, never a task; on a task's own screen "close the task"
closes that one task, behind the same question.

**Always allow** is a click only: said aloud it is refused, because it changes the rules for every
later call. Copying a secret to another session is the same. Allow once, approve the plan, deny and
the confirmations stay voice-able.

The buttons are named the way you would ask for them, "Show the dev servers", "Show the tasks",
"Stop the session", "Allow the command", "Approve the plan", and none of them carries a session's,
a task's or a server's name. A request the tab is sure of runs; words it is not sure of go to the
session on screen. With no session on screen, or while it waits on you, nothing is sent: the tab asks
"did you mean" or says it can't do that.

**Dictation.** To write a message before it goes, say "dictation" or tap the mic in the box. Alone it
opens an empty box; "dictation, run the cart tests" opens it with "run the cart tests" (the word
itself stays out of it). "Send a message" opens the empty box too. Once it is open, everything you say
lands in the box word for word, across pauses, and no action is picked from it, commands included,
until you say "send". Three phrases, each said on its own or at the end of a sentence after a pause,
end or change it:

| Say | What happens |
| --- | --- |
| "send" ("send it") | Sends what is in the box. |
| "undo that" | Takes back the last sentence. |
| "cancel" ("cancel it") | Drops the dictation and its text. |

Inside a sentence they are just words: "send me the logs" goes into the box.
