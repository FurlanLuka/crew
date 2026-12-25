# Voice OS

Voice OS is a tab of crew's page. It shows your sessions as cards: click, type, or talk to them. Say
"open all tasks" or "allow", or press the button, and the same thing happens. It needs no setup to
click and type in; talking to it takes three keys of your own. crew's own server runs it, and the
sessions stay on your machine and on your Claude Code login.

It has one design, laid out by the size of the screen, so it is the same page on a computer, a tablet
and a phone. [Chat](chat.md), the older page for the same sessions, is still there on Home.

## Contents

- [Keys](#keys)
- [The page](#the-page)
- [Sessions and groups](#sessions-and-groups)
- [Tasks](#tasks)
- [Tools](#tools)
- [Settings](#settings)
- [The / menu](#the--menu)
- [Speaking and clicking](#speaking-and-clicking)
- [Confirmations](#confirmations)
- [Dictating a message](#dictating-a-message)
- [News](#news)
- [On a phone or tablet](#on-a-phone-or-tablet)
- [Privacy and cost](#privacy-and-cost)
- [Troubleshooting](#troubleshooting)

## Keys

None is needed to click and type. Each adds something:

| Keys set | What you get |
| --- | --- |
| none | everything but voice |
| `soniox` | the mic in the box: [dictate a message](#dictating-a-message) |
| all three | [talk to it](#speaking-and-clicking), and hear the [news](#news) |

| Key | What it is for | Where it comes from |
| --- | --- | --- |
| `soniox` | hears you and speaks. Chat's dictation uses the same key | [soniox.com](https://soniox.com) |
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
service before they are saved; Jev's is saved as given, and the tab says so if Jev refuses it. A new key
needs no restart or reload. The keys stay with crew's server and never reach the page.

## The page

One big card in the middle holds what you are working on: a session, a task, or a list (**Sessions**
or **All tasks**). A fresh tab opens on **Sessions**, and so does closing the last card; a link to a
session opens that session, and a reload keeps what was on screen.

Opening something else parks what was there on the rail at the left, newest first. Each entry is
three lines of text: the name with its dot, its state in its colour ("Needs you · plan", "Working · 7
of 12 tests"), and in grey what it waits on ("Approve the plan?", "A call was blocked: git push") or
else the last thing it said. Click an entry to bring it back. **Back** brings back the newest one, and
⌘Z (when you are not typing) or a toast's **Undo** undoes the last step instead; a change that cannot
be undone, such as words sent or an answer given, says so. Until the first thing is parked, the big
card has the whole width and Sessions and All tasks sit in the top bar.

Inside a session you see its stream as Chat draws it, the tasks it opened as cards where it opened
them, and what it waits on (a permission, a plan, a question, a blocked call, queued words) above the
box, with the words that answer it. The box has the model, the mode, the context meter, a paperclip
for files and send. Words typed there go straight to the session, word for word, as in Chat.

Beside the big card there is one side card at a time: **Dev servers** (each server's log and link,
Start, Restart, Stop, and Fix for one that died), the workstream's **Tasks**, **Tools**, **Needs
you**, and what ran beside the session (sub-agents, other sessions asking it). Esc closes it. The top
bar counts what needs you; click it for the list. **Agents** beside it counts the sub-agents running now
in every session: click it for the list, and one for its steps. On a wide screen it also shows your Claude
usage, for the week and the last five hours; Settings shows it at every size.

When crew could not do something on one of your machines, a line under the top bar says so until you
press ✕.

## Sessions and groups

**Sessions** lists the active ones by group. **Open** on a row opens the session; the row itself opens
its details beside the list:

- **Name**: rename it, or clear the name to go back to crew's.
- **Group**: move it to another group, take it out, or make a new one. A group is two sessions or more,
  so a new one asks for the second, and taking one out of two ends it.
- **Active**: **Deactivate** stops its Claude and keeps the conversation. It asks first while the session
  is working. **Activate** starts it again.
- **Remove**, for a plain session: takes it out of crew. Its folder stays.

A session whose Claude stopped by itself says what went wrong above its stream, with **Restart**, and is
listed under **Needs you**. Nothing you sent it is lost: the restart sends what waited. A group's name in the
list opens the group: rename it, take one out, deactivate them all, or ungroup.

**Start a session**, under the list, asks which machine first (when you have more than one), then
offers its inactive sessions to activate, or a new plain session in a folder you name. A machine that is
offline is listed with why. Repos and workstreams are made in Set up.

## Tasks

**Tasks** beside a session lists its workstream's open tasks; **All tasks** lists everyone's. Each row
opens the task and has **Close**, which asks first.

- **New task** takes a name, what it is about, and whether it starts with the main session's context
  (summarised). Adding one does not start it. By voice you give only the name.
- **Details**, on a task's own screen, shows where it stands, its facts and runs, a limit it hit, what it
  is about, and its buttons, with **Stop** while it runs.
- **Show closed** lists those closed in the last 7 days, the newest 30. Open one for its details, or
  **Reopen** it: it waits there until you start it, and one that ran before goes on where it was
  (**Continue**). `crew task ls --all` lists the older ones.

## Tools

**Tools** beside a session lists your saved prompts. **Run in the main session** sends the prompt to that
session, as if you had typed it, and activates the session if it was not; **Run as a task** starts a new
task with it. Each asks first. **Add a tool**, **Edit** and **Delete** change the list, which every workstream shares.

## Settings

The gear at the right end of the top bar opens **Settings**; press it again to go back. Each row opens
its details beside the list:

- **Phone and tablet**: the code to scan, the devices signed in, Tailscale
  ([below](#on-a-phone-or-tablet)).
- **Voice**: the three keys.
- **What you can say**: examples to try.
- **Opening crew**: Home, Voice OS or Chat first, remembered by this browser.
- **Machines**: which are connected, and why one is not.
- **Discord**: where messages and files go, and turning it off.

## The / menu

Type `/` at the start of the box for the session's own commands and Voice OS's: `/reload-plugins`,
`/reload-skills`, `/model`, `/mode`, `/stop`, `/debug`, `/update` and `/restart`, the same as
[Chat's](voice-os-commands.md#the-pages-own--commands). Arrow keys move, Enter or Tab picks, Esc closes.

## Speaking and clicking

With all three keys set, voice turns on when the tab opens, so you can talk to it straight away. Turn it off with the voice button left of
the box and this browser remembers that until you turn it on again; going to Home or Chat turns it off
for the moment. A browser that won't open the mic without a tap (Safari on an iPhone, or a permission
you said no to) gets a line saying to tap the mic. Every button on screen is also something you can
say, and crew picks the action the button would run, so "dev servers", "show tasks",
"open the checkout task", "go back", "allow" or "approve the plan" do what clicking them does. You
don't need exact words: say it your way and it matches what is on screen. A line above the box shows
your words as they are heard, then what it heard and what it did, and crew's log keeps every turn:
`crew server logs --cat=os-turn` shows what was heard, what was picked and how sure
it was, and what ran. The words of a message, dictated or said straight to a session, never go in it,
only their length.

The full list of what the tab understands, with examples, is in
[Chat and Voice OS commands](voice-os-commands.md#what-you-say-in-the-voice-os-tab).

## Talking to a session

With a session or a task in the big card and voice on, just talk to it. What you say that is not a
request for the tab goes to the session word for word, as soon as you finish the sentence: "run the
cart tests", "why did you pick a queue", "yes, push it". "Dev servers" or "go back" still do what
they always do. When it isn't clear which you meant, the words go to the session; the tab asks "did
you mean" only when it hesitates between two of its own requests.

- **There is no review.** The words go out as they were heard, and with voice on that includes
  anything said near the mic. To write a message first, say "dictation" (below).
- **To talk to someone else, say "stop listening".** Voice stays on, but nothing you say is shown, run
  or sent until you say "listen", on its own, or press the voice button. You still hear news, and typing and the
  mic in the box work. The microphone stays open to hear "listen", so Soniox still gets what is said and
  bills it; turn voice off to end that.
- **A pause ends a sentence.** Two thoughts with a real pause between them are two messages, sent in
  the order you said them. Use a dictation for a long one.
- **It keeps sending in a hidden browser tab.** While voice is on, the session in the big card hears
  you even when you look at something else. Turn voice off when you don't want that.
- **Not while it waits on you.** With a permission, a plan or a question open, nothing is sent this
  way: answer it first. A session you haven't activated takes a dictation only, and sending that
  activates it.
- **Words that couldn't go stay.** If the session doesn't take them, or the tab couldn't work out what
  they were, they are in its box to send again, and the tab says why.
- **A short "yes" or "no" within a minute of another session asking something** is not sent to the
  one on screen: the tab asks whether you meant the other one. "Yes" opens it, "no" sends your words
  here.
- **Undo skips messages.** "Undo that" takes back the last change to the screen; a message sent stays
  sent.

The voice watches the session with you. It knows its state, a task's summary, the last thing you told
it and the lines it said aloud lately, so "what is it doing?" and "what did it say?" are answered on
the spot, and it tells you the session's news for it. It reads only those lines, not the whole
conversation. Anything about the work itself ("why did you do it that way?") goes to the session.

## Confirmations

Things that are hard to take back ask first, whether you clicked or spoke: running a held command,
restarting or stopping the dev servers, adding a task by voice, closing a task, running or deleting a tool, removing a session, deactivating one that is
working or a whole group, and taking a session out of a group of two, which ends the group. A session
you name ("rename signals to billing") asks on a card beside. Answer with **Yes** or **No**, or say "yes"
or "no".

A few answers are clicks only. **Always allow** changes the rules for every later call, and copying a
secret hands a file to another session, so said aloud they are refused and the tab asks you to press
the button. Saving a key, making or revoking a phone's code, turning Discord off and making a new group are clicks too.
Allow once, approve the plan and deny still work by voice. "Deny" alone denies with no
reason; "deny, use the staging database" sends your reason with it, word for word.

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
to the team" are text. Enter or the send button sends too, Escape or Cancel drops it. If the session refuses
the message (it waits on a permission, say), the text stays in the box for another try. Opening
another card, in the big card or beside it, ends the dictation and drops its text, with a toast saying
so.

## News

When a session finishes a turn worth hearing about, the tab shows it as a toast ("store-front asks:
push it now?") with **Open**, and says it aloud while voice is on. Most sessions write that line
themselves; when one didn't, Claude Haiku writes it on your `anthropic` key. It goes to the tab you
looked at last. A tab you just closed counts for five more minutes, so the news is there if you come
back; after that nothing is written.

## On a phone or tablet

It is the same page, laid out by the size of the screen. On a tablet, details open on the right as they do
on a computer. On a phone they slide up from the bottom, logs take the whole screen, the rail becomes a
strip of chips above the card, and the phone's own back is **Back**. Make a computer's window
narrow and it does the same.

To add one, open Settings → **Phone and tablet** on the computer, press **New code** and scan it. The link
carries a key of the device's own, so it opens signed in, and it first shows how to save it to the home
screen, where it opens full screen like an app. Codes, Tailscale and **Revoke** are on the computer only: a
lost phone cannot make more. Revoking one ends its Voice OS session at once, voice included.
[Add your phone](chat.md#add-your-phone) has the ways to reach this machine and the certificate step.

## Privacy and cost

**What leaves your machine from this tab:**

- **Your voice** goes to Soniox while voice is on, and what it says back comes from there.
- **What you ask for, and what the cards show,** go to Soniox, Jev and Anthropic, to match what you
  say to what is on screen: session labels, task titles, branch names, the state of each card.
- **A question you answer by voice** sends its options to Anthropic, to match your words to one.
- **A message you say or dictate** goes to Soniox to become text, and then to your session. One you
  say without "dictation" also goes to Jev, which is how the tab knows it was not a request.
- **What goes on in the session on screen** goes to Soniox while voice is on, so the voice can talk
  about it: a task's summary, the last message you sent it (typed ones too) and the last five lines it
  wrote to be said aloud, up to 300 characters each. The rest of the conversation does not.
- **News** a session didn't word itself sends that reply to Anthropic (up to 6,000 characters of it)
  with the start of your last message. News said aloud goes to Soniox, and to Jev as part of what is on
  screen.

Your Claude Code sessions run on your machine and talk to Anthropic as they always do. Chat sends
audio only to Soniox while you dictate and makes no Anthropic calls of its own, so if you would
rather none of the above leaves your machine, leave the `jev` and `anthropic` keys unset and use Chat.

**Cost:** each service bills your own key. Soniox bills the time voice is on, listening or speaking,
so turn voice off when you don't need it. Going to Home or Chat turns it off, and closing the browser
tab does within half a minute. Switching to another browser tab does not: it keeps listening. Each
request is a Jev call or two and sometimes a Haiku one, and news is one Haiku call at most per finished turn,
none when the session wrote its own line. Your sessions use your Claude plan as in Chat.

## Troubleshooting

**There is no mic, or no voice button.** The mic needs the Soniox key, the voice button all three.
Settings → Voice shows which are set.

**It says a key was refused.** The service behind it did not take the key. Set it again in Settings →
Voice; the next request uses the new one. After a new Soniox key, turn voice on again.

**A key works but requests fail.** The account behind it may be out of credit: crew says it couldn't work
that out, or that voice couldn't start, and `crew server logs --cat=os` has the status the service gave.

**There is no news.** It goes to the tab you looked at last, up to five minutes after you closed it.
If a session's own lines come through and others don't, check the `anthropic` key.

**It says it is reconnecting.** The tab keeps what it showed and reconnects by itself. Your sessions
keep working, and Chat works the whole time: open it from Home to carry on by typing. Restarting crew's
server starts the tab afresh, without what was parked on the rail. A second tab of Voice OS takes the
session over; the first offers **Use it here**.

**"Can't reach crew's server."** crew's server is not running or not answering. Run `crew` in a
terminal to start it, and `crew server logs` to see why it stopped.

**A session on another machine says it is out of reach.** Words you send it wait until that machine
is back; [the Chat guide](chat.md#troubleshooting) covers the machine fixes.

More: [the Chat guide](chat.md) · [Chat and Voice OS commands](voice-os-commands.md) ·
[every crew command](../commands.md#crew-server)
