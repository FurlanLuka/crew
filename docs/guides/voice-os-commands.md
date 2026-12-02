# Voice OS commands

Voice OS has no spoken commands. There is no router deciding what your words mean: what
you type goes to the session on your screen, and everything else is a click or one of the page's
own `/` commands. This page lists those commands and where each action lives on the page. For the
bigger picture, read the [Voice OS guide](voice-os.md). The page is now called Chat: its own
commands sit under the **Chat** heading in the `/` menu.

## Contents

- [What you type](#what-you-type)
- [The / menu](#the--menu)
- [Voice OS's own / commands](#voice-oss-own--commands)
- [Where each action is](#where-each-action-is)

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

Type `/` at the start of the box, in a session or in Set up's chat, and a menu opens. The session's
own commands come first: Claude Code's built-ins that work here, your project and user commands,
skills and plugin commands, each with its description. The page's own come after them, under **Chat**. Typing
narrows the list, the arrow keys move, Enter or Tab picks and Esc closes. Picking one of Claude's
fills it in so you can add to it (`/review the auth change`), and it goes to the session as words.
A Voice OS command of the same name hides the session's.

`/clear` and `/compact` are Claude's, but they wait for your yes first (**Clear** or **Compact**,
or **Keep it**).

## Voice OS's own / commands

These run on the page and never reach Claude.

| Command | What it does |
| --- | --- |
| `/reload-plugins [force]` | Reloads the session's plugins and says what changed in its stream. When the reload would change the session's tools and throw away its cached context it holds and tells you; `force` reloads anyway. |
| `/reload-skills` | Reloads the session's skills. |
| `/model <opus\|sonnet\|haiku\|model id>` | Switches the session's model for its next turn, as the model chip does. |
| `/mode <auto\|plan\|ask\|skip>` | Switches the session's permission mode, as the mode chip does. |
| `/stop` | Stops the session's turn. The session stays open. |
| `/debug <what went wrong>` | Saves a debug note with a snapshot of what Voice OS shows now (`crew server debug-notes` reads it). Works anywhere, with or without a session. |
| `/update` | Installs the latest crew on the main machine, whichever box you type it in, and offers to restart crew's server; it never restarts on its own. Other machines update from the main on their next connect. |
| `/restart` | Restarts crew's server. |

The first five need a session on screen (Set up's chat counts); without one the page says "Open a
session to use /…". A command typed wrong shows how to type it instead of going anywhere.

## Where each action is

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
