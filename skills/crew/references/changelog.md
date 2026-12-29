# The changelog

What was done in a workstream: one entry per piece of work (a feature, a fix, a decision, a piece
of research), whichever session did it. Read it when the developer means something from before
("the alerts thing", "what did we decide about retries") instead of asking them again.

crew's server records it while Chat's sessions work — the developer's words, what the session told
them, commits, pull requests, merges and releases — and has Claude write each entry's title, summary
and steps when the work changes or pauses. Tasks have no changelog of their own: their work is in
their workstream's. An entry is `in progress`, `left unfinished`, or done, shown by how it ended
(`merged`, `released`, `decided`, …). Finished work picked up again later is a new entry that names
the one it continues. The words stay on this machine, in `~/.crew/changelog`; no backup copies them,
and a removed workstream's changelog is kept and still found (`<key>` below names it).

```
crew changelog ls [<ref>]                       <n>\t<in progress|left unfinished|outcome>\t<date>\t<title>   --json: {ref, removed, paused, entries}
crew changelog show <ref> <n>                   the summary, what changed, then <item>\t<date time>\t<main session|task n>\t<kind>\t<text>   --json: {ref, removed, entry}
crew changelog search <words>… [--in=<ref>] [--project|--all]
                                                <ref|key>\t<n>\t<in progress|left unfinished|outcome>\t<title>\t<where it was found>   --json: {scope, results, more, unreadable}
crew changelog add <ref> <title>                Added: <n> <title> (crew changelog undo <ref>)
crew changelog rename <ref> <n> <title>         Renamed: <n> <title> (crew changelog undo <ref>)
crew changelog join <ref> <n> <into>            Joined: <into> <title> (crew changelog undo <ref>)
crew changelog split <ref> <n> --from=<item>    Split: <new n> <title> (crew changelog undo <ref>)
crew changelog unlink <ref> <n>                 Link removed: <n> <title> (crew changelog undo <ref>)
crew changelog done <ref> <n>                   Marked as done: <n> <title> (crew changelog undo <ref>)
crew changelog continue <ref> <n>               Continued: <n> <title> (crew changelog undo <ref>)
crew changelog undo <ref> [--change=<id>]       Undone: <what>
crew changelog rm <ref> [<n>] [--yes]           Deleted <what>
```

Every word of a search has to be there, in any case. It covers the session's own workstream (or
`--in`), its project with `--project`, everything on this machine with `--all`; start narrow and
widen when nothing matches. Inside a session `ls` and `search` know the workstream (`CREW_REF`).

The entries are the developer's record: correct one only when they ask. Each correction can be
taken back once (`undo`; `--change=<id>` from its `--json` refuses when something else was corrected
since). `rm` cannot, deletes the recorded words too, and without `--yes` only says what would go.
`add` and `continue` take effect in the main session with the developer's next message.
