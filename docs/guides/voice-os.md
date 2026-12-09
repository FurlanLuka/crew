# Voice OS

Voice OS is the third tab of crew's page, beside Chat and Set up. It shows the same sessions Chat
does, but you work with them by speaking or clicking: say "open all tasks" or "allow", or press the
button, and the same thing happens. It runs on a hosted generative-ui session server that listens
to you and picks the action, while the sessions themselves stay on your machine and on your Claude
Code login, exactly as in Chat.

Chat needs none of this. If you only type, or only dictate into a box, [Chat](chat.md) does it with
one Soniox key and sends nothing to the session server.

## Contents

- [Keys](#keys)
- [The page](#the-page)
- [Speaking and clicking](#speaking-and-clicking)
- [Confirmations](#confirmations)
- [Dictating a message](#dictating-a-message)
- [News](#news)
- [On a phone](#on-a-phone)
- [Privacy and cost](#privacy-and-cost)
- [Troubleshooting](#troubleshooting)

## Keys

The tab takes up to three keys, all optional for the rest of crew. None is ever asked for at
start, and Chat works the same with or without them.

- **`genui`**, the browser key. Without it the tab shows one card saying how to set it, and nothing
  else.
- **`genui-announce`**, the server key crew's server posts [news](#news) with. It never leaves your
  machine.
- **`anthropic`**, an Anthropic API key that words the news with Claude Haiku.

Get the first two from the dashboard at
[platform.voiceos.lukafurlan.com](https://platform.voiceos.lukafurlan.com): make an account, then a
key, and add each address you open crew's page from (the localhost link, the proxy's HTTPS link, your
Tailscale address) to that key's allowed origins. crew keeps one `genui` key, and one key can allow
several addresses. The session server ties each session to the address that made it, so the browser
key reaching the page opens nothing anywhere else. The Anthropic key
comes from your [Anthropic Console](https://console.anthropic.com).

Set them in Settings → Keys, or from a terminal:

```bash
pbpaste | crew server keys set genui
pbpaste | crew server keys set genui-announce
pbpaste | crew server keys set anthropic
```

`crew server keys` lists all three beside Soniox's, each set or not set. The Anthropic key is checked with Anthropic before it is saved; the genui ones
are saved as given. A key saved while the server runs needs no restart: reload the tab.

The session server is `https://api.voiceos.lukafurlan.com` unless `VOICEOS_GENUI_URL` names another
one in the environment crew's server starts in.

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
bar counts what needs you; click it for the list.

## Speaking and clicking

Voice turns on when the tab opens, so you can talk to it straight away. Turn it off with the voice button left of
the box and this browser remembers that until you turn it on again; leaving the tab turns it off for
the moment. A browser that won't open the mic without a tap (Safari on an iPhone, or a permission
you said no to) gets a line saying to tap the mic. Every button on screen is also something you can
say, and the session server picks the action the button would run, so "dev servers", "show tasks",
"open the checkout task", "go back", "allow" or "approve the plan" do what clicking them does. You
don't need exact words: say it your way and it matches what is on screen. A line above the box shows
your words as they are heard, then what it heard and what it did, and crew's log keeps every turn:
`crew server logs --cat=genui-turn` shows what was heard, what the session server picked and how sure
it was, and what ran. The words of a message you dictate never go in it, only their length.

The full list of what the tab understands, with examples, is in
[Chat and Voice OS commands](voice-os-commands.md#what-you-say-in-the-voice-os-tab).

## Confirmations

Things that are hard to take back ask first, whether you clicked or spoke: running a held command,
restarting or stopping the dev servers, closing a task. Answer with **Yes** or **No**, or say "yes"
or "no".

A few answers are clicks only. **Always allow** changes the rules for every later call, and copying a
secret hands a file to another session, so said aloud they are refused and the tab asks you to press
the button. Allow once, approve the plan and deny still work by voice. "Deny" alone denies with no
reason; "deny, use the staging database" sends your reason with it, word for word.

## Dictating a message

With a session in the big card and voice on, say "input" to start a message; pressing the mic does
the same with voice off. "Input" said on its own opens an empty box, and "input, the build is green"
opens it with "the build is green" already in it; the word itself never lands in the message.
Nothing else starts one, so anything you say without "input" is a request as usual. From then on
everything you say goes into the box exactly as you said it, across pauses, until "send", and
nothing in it is read as a command: "show the dev servers" or "close everything" in the middle
of a message is part of the message. Nothing is said back. The words still being heard show under
the box, and you can type over what is there.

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
push it now?") with **Open**. crew's server writes the line with Claude Haiku and your `anthropic`
key, and posts it to the session server with `genui-announce`, which hands it to the last browser
that opened the tab. Without the Anthropic key only a session's questions become news, in plain
words; without `genui-announce` there is no news at all.

## On a phone

The tab works on a phone too, at `/os` on the same address as Chat. The rail becomes a strip of chips
above the card, side cards slide up from the bottom, logs take the whole screen, and the phone's own
back is **Back**. The phone uses the same `genui` key: add the address it opens the page from (your
Tailscale address or the proxy's HTTPS link) to that key's allowed origins on
[platform.voiceos.lukafurlan.com](https://platform.voiceos.lukafurlan.com) (see [Keys](#keys)).
After you revoke a phone, set a new `genui` key: the phone's browser had the old one.

## Privacy and cost

**What leaves your machine from this tab:**

- **Your voice and your dictation** go to the hosted session server while you speak.
- **What the cards show** goes there too, so it can match what you say to what is on screen: session
  labels, task titles, branch names, the state of each card, and the messages you dictate.
- **News** sends the end of a finished turn to Anthropic to be worded by Claude Haiku, on your
  `anthropic` key, then the line to the session server.

Your Claude Code sessions run on your machine and talk to Anthropic as they always do. Chat sends
audio only to Soniox while you dictate and makes no Anthropic calls of its own, so if you would
rather none of the above leaves your machine, leave the tab's keys unset and use Chat.

**Cost:** the session server's use is on your dashboard account. News costs a few Haiku calls per
finished turn on your Anthropic key. Your sessions use your Claude plan as in Chat.

## Troubleshooting

**The tab shows one card asking for a key.** There is no `genui` key. Set one in Settings → Keys or
with `pbpaste | crew server keys set genui`, then reload the tab.

**There is no news.** `genui-announce` is missing, or the news went to another browser: it goes to
the last one that opened the tab. Without `anthropic`, only questions are news.

**It says it is reconnecting, or the session server is down.** The tab keeps what it showed and
reconnects by itself. Your sessions keep working, and Chat works the whole time: open it from Home
to carry on by typing. A second tab of Voice OS takes the session over; the first offers **Use it
here**.

**"Can't reach crew's server."** crew's server is not running or not answering. Run `crew` in a
terminal to start it, and `crew server logs` to see why it stopped.

**A session on another machine says it is out of reach.** Words you send it wait until that machine
is back; [the Chat guide](chat.md#troubleshooting) covers the machine fixes.

More: [the Chat guide](chat.md) · [Chat and Voice OS commands](voice-os-commands.md) ·
[every crew command](../commands.md#crew-server)
