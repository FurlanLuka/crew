# Chat commands

What you type in a session's box goes to that session, word for word. Three things do more: the `/`
commands, and, with voice on, what you say and how a dictation ends. For the bigger picture, read
[the Chat guide](chat.md).

## Contents

- [The / menu](#the--menu)
- [Chat's own / commands](#chats-own--commands)
- [What you can say](#what-you-can-say)

## The / menu

Type `/` at the start of the box, in a session, and a menu opens. The session's
own commands come first: Claude Code's built-ins that work here, your project and user commands,
skills and plugin commands, each with its description. Chat's own come after them, under **Chat**. Typing
narrows the list, the arrow keys move, Enter or Tab picks and Esc closes. Picking one of Claude's
fills it in so you can add to it (`/review the auth change`), and it goes to the session as words.
One of Chat's own of the same name hides the session's.

`/clear` and `/compact` are Claude's, but they wait for your yes first (**Clear** or **Compact**,
or **Keep it**).

## Chat's own / commands

These run on the page and never reach Claude.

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

The first five need a session on screen (Setup counts); without one the page says "Open a
session to use /…". A command typed wrong shows how to type it instead of going anywhere.

## What you can say

With [voice on](chat.md#speaking-and-clicking), every button is also something you can say, and what you say is
matched to the buttons on screen, so the words below are examples rather than a fixed grammar: say
it your way and crew picks the same action the button would run. A line above the box
says what it heard and what it did; `crew server logs --cat=os-turn` has every turn, with what
was picked and how sure it was (a message, said or dictated, only by its length).

| Say | What happens |
| --- | --- |
| "show all tasks", "all the tasks" | The big card shows every task, across workstreams. |
| "show all sessions", "my sessions" | The big card lists the sessions. |
| "go home", "open the home screen" | The big card shows Home: what you can do, and what needs you. |
| "open Setup", "go to the setup session" | The big card shows Setup, the session that sets things up. "open crew" does too, unless a workstream is called crew. |
| "open store-front", "can you open the store front", "open it", "continue without one" | While the first project is set up, once the row offers that button: presses it. Nothing you say then opens another page: what is not about Setup's own card goes to Setup. |
| "show the checks" | With Setup on screen: what it is setting up, and its checks, open beside it. |
| "ask Setup to add the signals repo", "tell Setup to start store-front" | Sends Setup what comes after, from any screen, without leaving it. |
| "show my workstreams", "show my repos" | The big card lists them, from every machine. |
| "show the work group", "open my personal sessions" | The big card lists that group's sessions alone. |
| "dev servers", "show me the dev servers", "open the dev servers" | The session's dev servers open beside the big card. |
| "open the page", "open this dev server", "open web" | That server's page opens in a new browser tab. With none up, the dev servers open instead. With several running, Chat asks which when it isn't clear. If the browser blocks the tab, tap **Open** on the line that appears. |
| "show tasks", "what are the tasks" | The workstream's tasks open beside it. |
| "show the changelog", "open the changelog" | On a main session: the workstream's changelog opens beside it. |
| "open the retry button one", "what did we do about phone alerts" | With the changelog open: opens that entry. "back to the changelog" returns to the list. |
| "search the changelog for retries" | With the changelog open: searches this workstream. Widening it to the project or to everything is a click. |
| "add an entry called billing page" | With the changelog open: adds it, and your next message in the main session goes to it. |
| "mark it as done", "continue this", "rename it to billing page" | With an entry open: does it, with Undo. "delete this entry" asks first. Splitting and picking the entry to join are clicks. |
| "add the earlier conversations" | With the changelog open: asks how far back to go, then reads what you did here before the changelog began. "the last 30 days" or "all of them" starts it, "stop reading them" ends it. |
| "open tools", "show the tools" | The saved tools open beside it. |
| "run the review tool" | With the tools open, asks, then runs it as a new task; "run the review tool in the main session" sends it to that session instead. |
| "delete the review tool" | Asks first, then deletes it. Adding and editing one is typed. |
| "what needs me" | The Needs you card opens beside it. |
| "show the agents", "what agents are running" | This session's sub-agents open beside it, the running ones first. |
| "go there", "open it directly", "take me there" | Within a minute of news from another session, opens that session. Later, the words go to the session on screen. |
| "open store-front", "open signals", "open the checkout task" | Opens that session or task in the big card. A workstream's name alone never finds its tasks; "open the first one" picks from a list on screen. |
| "close this" | Closes the card in play. |
| "go back", "can I go back?" | Closes the card beside, or brings back the newest entry on the rail. Nothing is said aloud, you see it, unless there is nothing to go back to or it dropped a question you had not answered. |
| "allow" | Allows the permission it asks for, this once. |
| "deny", or "deny, use the staging database instead" | Denies it; anything after "deny" is your reason, sent word for word. "deny" alone denies with no reason. |
| "approve the plan" | Approves the plan; "reject the plan, keep the old schema" sends it back with your words. |
| "yes" / "no" | Answers a held command, a redirect or a confirmation Chat asked ("Close store-front#3?"). |
| "stop it", "stop" | Stops the session's turn. |
| "new task: fix the cart totals", "create a task to fix the cart totals" | Writes a short name from your words and asks, "Add a task to store-front: Fix cart totals?". "yes" adds it to the workstream on screen, with your words as what it is about. It is not started. |
| "can you create a task for this", "create a task for this", or a task asked for further into what you say, with a session on screen | Goes to that session as your message: it knows the work, and opens the task itself. |
| "I want to create a new task" | Asks "What should the task do?": the next thing you say is what it is about. "never mind" drops it. |
| "add a task to store-api to backfill the payments" | The same, in the workstream you name, from any screen. |
| "close task 4", "delete task four" | Closes it at once and says which, when that is all you say and its session, its workstream's tasks or All tasks is on screen. While the task is running, or when two workstreams on screen have a task 4, it asks first, as below. |
| "close the checkout retry task", "close task 4 and 5" | Opens the Close tasks card, which asks first: "Close task #4 Checkout retry? Its copy goes to the trash; its branch is kept if unmerged." "yes" closes it, "no" keeps it, and the tasks are back. A task's number is its own (#4), never its place in the list; from All tasks, a number two workstreams share asks which one. |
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
| Anything else, with a session or task on screen | Goes to that session word for word, as one message, about two seconds after you stop talking. |

A task is made only when you ask for one: "new task", "add a task", "create a task". With a session on
screen, what you say must open with that ("okay", "I want to" or "in store-api" may come first). Anything
else is for that session, even when it sounds like work.

Delete and close are the same thing for a task: crew keeps no hard delete. Closing trashes the task's
copy of the repos and deletes its branch only when it is merged, so unmerged work stays reachable.
"close this" still closes the card in play, never a task; on a task's own screen "close the task"
closes that one task, behind the same question.

**Always allow** is a click only: said aloud it is refused, because it changes the rules for every
later call. Copying a secret to another session is the same. Allow once, approve the plan, deny and
the confirmations stay voice-able.

The buttons are named the way you would ask for them, "Show the dev servers", "Show the tasks",
"Stop the session", "Allow the command", "Approve the plan", and none of them carries a session's
or a task's name. A request Chat is sure of runs; words it is not sure of go to the
session on screen. With no session on screen, or while it waits on you, nothing is sent: Chat asks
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
