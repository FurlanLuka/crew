# The changelog

What was done in a workstream: one entry per piece of work (a feature, a fix, a decision, a piece
of research), whichever session did it. Read it when the developer means something from before
("the alerts thing", "what did we decide about retries") instead of asking them again.

crew's server records it while Chat's sessions work — the developer's words, what the session told
them, commits, pull requests, merges and releases — and has Claude write each entry's title, summary
and steps when the work changes or pauses. Tasks have no changelog of their own: their work is in
their workstream's. An entry is `in progress`, `left unfinished`, or done, shown by how it ended
(`merged`, `released`, `decided`, …). Finished work picked up again later is a new entry that names
the one it continues. The words are kept on this machine, in `~/.crew/changelog`, and sent to
Claude for the summaries, on the developer's login; no backup copies them, and a removed workstream's changelog is kept and still found (`<key>` below names it).

```
crew changelog ls [<ref>]                       <n>\t<in progress|left unfinished|outcome>\t<date>\t<title>   --json: {ref, removed, paused, backfill, entries}
crew changelog show <ref> <n>                   the summary, what changed, then <item>\t<date time>\t<main session|task n>\t<kind>\t<text>   --json: {ref, removed, entry}
crew changelog search <words>… [--in=<ref>] [--project|--all]
                                                <ref|key>\t<n>\t<in progress|left unfinished|outcome>\t<title>\t<where it was found>   --json: {scope, results, more, unreadable}
crew changelog add <ref> <title>                Added: <n> <title> (crew changelog undo <ref>)
crew changelog rename <ref> <n> <title>         Renamed: <n> <title> (crew changelog undo <ref>)
crew changelog join <ref> <n> <into>            Joined: <into> <title> (crew changelog undo <ref>)
crew changelog split <ref> <n> --from=<item>    Split: <new n> <title> (crew changelog undo <ref>)
crew changelog unlink <ref> <n>                 Link removed: <n> <title> (crew changelog undo <ref>)
crew changelog done <ref> <n> [--unfinished]    Marked as done: <n> <title> (crew changelog undo <ref>)   --unfinished: Closed as unfinished: …
crew changelog continue <ref> <n>               Continued: <n> <title> (crew changelog undo <ref>)
crew changelog undo <ref> [--change=<id>]       Undone: <what>
crew changelog rm <ref> [<n>] [--yes]           Deleted <what>
crew changelog backfill <ref> [--since=<date|30d>] [--dry-run|--stop]
                                                <main session|task n>\t<from>\t<to>\t<conversation>   --json: {ref, started, conversations}
```

Every word of a search has to be there, in any case. It covers the session's own workstream (or
`--in`), its project with `--project`, everything on this machine with `--all`; start narrow and
widen when nothing matches. `ls` ends with a line when earlier conversations are being read or some
could not be, and one when summaries wait. Inside a session `ls` and `search` know the workstream (`CREW_REF`).

The entries are the developer's record: correct one only when they ask. Each correction can be
taken back once (`undo`; `--change=<id>` from its `--json` refuses when something else was corrected
since). `done --unfinished` closes work nobody goes on with: it joins the finished ones, shown as
`unfinished`. `rm` cannot be undone, deletes the recorded words too, and without `--yes` only says
what would go. `add` and `continue` take effect in the main session with the developer's next
message.

## Conversations from before the changelog

`backfill` adds what was done before the changelog began ("add my old sessions", "why is the
changelog empty?"): the conversations Claude Code still has of the main session and its tasks. It is
**Add earlier conversations** on the page.

1. `crew changelog backfill <ref> --dry-run` lists the ones it would read, oldest first. Tell the
   developer how many there are and how far back they go.
2. Reading them uses the developer's Claude plan, so start it only when they asked for it. With many,
   offer `--since=30d` (or a day, `--since=2026-03-02`) first.
3. Without `--dry-run` it returns at once. crew's server, which has to be running (`crew server
   status`), reads them one after the other and writes the entries up.
4. `crew changelog ls <ref> --json` says how far it is: `backfill: {at, total, read, failed, left,
   unreadable}`, over when `left` is 0. `paused` says when Claude cannot be asked (`limit`, `login`,
   `missing`: no Claude Code on that machine, `error`); it goes on by itself. When it is over, tell the
   developer how many are `unreadable`.

`--stop` reads no more of them and keeps what was added. A conversation is read once, so running it
again adds nothing twice, not even entries that were deleted; ones that failed are tried again. Only
`crew changelog rm <ref>`, the whole changelog, lets them all be added again. Running it while some
are still being read replaces what is left, so look at `ls --json` first.

It cannot reach further back than Claude Code does, which deletes conversations after 30 days unless
set otherwise. The words it adds are kept until they are deleted here. In a workstream that works in a
repo's own checkout (`direct`) or a folder of the developer's, conversations held there outside crew
count too.
