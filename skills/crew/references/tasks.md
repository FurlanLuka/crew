# Tasks and tools

Tasks beside a workstream's main session, and saved prompts.

A task is a note, or an agent working beside a workstream's main session in a throwaway scratch
copy (a git worktree of every repo on `task/<id>` from the main checkout's HEAD — no `.env`, no
install, no ports; servers and installs belong to the main session). It is `<ref>#<n>`. Statuses:
`not_started`, `working`, `waiting` (on something outside), `needs_you` (blocked on the
developer), `done`. A task opened from another workstream's session reports back there as a done
task when it closes; a report starts nothing. A task session has `CREW_TASK=<ref>#<n>` and cannot
change its own `--budget`, `--rounds`, `--spent-run`, `--about`, `--reported` or `--attached` — a
nudge, not a boundary (the agent could edit the file). crew's server also refuses a task session installs,
`crew dev`, root (`sudo`, `doas`, `su`, `pkexec`, `run0`) and any command with the text `CREW_TASK`
in it (quoted or not) other than the plain reads `echo $CREW_TASK` and `printenv CREW_TASK` — the
same kind of nudge: a name built by expansion or indirection (`${v}_TASK`, `$'…'`) is out of its
reach. It refuses a task's Edit, Write and NotebookEdit outside the task's own folder, and Bash
writes into the main checkout (a `>`/`>>` redirect into it, `cd` into it, `git -C <checkout>` with
a writing subcommand). `task add --fork-main` (`fork_main` on the task) starts its first run in
crew's server from the main session's conversation, compacted to what the task needs; the main session
is not changed. Text limits: title 200 characters, summary
1000, body 20000, fact label 40, value 300, 20 facts; a title or fact is one line. A round is a
fresh start: `task start --resume` (the next words after an idle release) counts none. While
Chat has a task's session open (`task set --attached=<pid>`), `task close`, `rm workstream`,
`rm <project>` and `rename workstream` refuse: "<ref>#<n> has a session open in Chat — stop
it there first". A sender on another machine is
`<machine>:<ref>`: crew's server on the main machine delivers that report (`task add … --about --done`,
the same closing never twice) and marks it delivered (`task set --reported`).

```
crew task add <ref> <title> [--body=<text>|-] [--from=<ref>[#n]] [--budget=<usd>] [--rounds=<n>] [--fork-main] [--about=<machine>:<ref>#<n> --about-closed=<time> [--summary=<text>] [--fact=<label>=<value>]… --done]
                                                                   <ref>#<n>\t<status>\t<title>   --json: the task
crew task ls [<project>[/<workstream>]] [--all]                    <ref>#<n>\t<status|closed>\t<title>\t<summary|->   --json: [task]
crew task show <ref>#<n>                                           <ref>#<n>  <title> and its status block
crew task set <ref>#<n> [--status=<s>] [--summary=<text>] [--fact=<label>=<value>]… [--replace-facts] [--title=<t>] [--body=<text>|-] [--budget=<usd>] [--rounds=<n>] [--session=<id>] [--spent-run=<usd>] [--reported] [--attached=<pid>|--detached]
                                                                   Updated <ref>#<n>: <status>   (a closed task takes --reported / --detached alone)
crew task start <ref>#<n> --owner=<pid> [--resume] [--session=<id>]   Started <ref>#<n>: Working   (refused while a live run holds it, or at a limit)
crew task stop <ref>#<n> [--idle] [--run=<id>]                     Stopped <ref>#<n>: <status>   (--run: only that claim; --json adds released)
crew task hand <ref>#<n>                                           Task <ref>#<n> hands its work over: … (--json: {text, task})
crew task close <ref>#<n>                                          Closed <ref>#<n>, the branches deleted and kept, and where it reported   --json: {task, deleted_branches, kept_branches, reported, undelivered}
crew task reopen <ref>#<n>                                         Reopened <ref>#<n>: Not started
crew task worktree create|remove                                   create: <folder>   (a task session's WorktreeCreate/WorktreeRemove hook: JSON on stdin, CREW_TASK set)
crew tool add <name> --prompt=<text>|-                             Added tool <name>
crew tool ls                                                       <id>\t<name>\t<main|task|->\t<prompt's first line>   --json: [{id, name, prompt, last}]
crew tool set <name|id> [--name=<n>] [--prompt=<text>|-] [--last=main|task]   Updated tool <name>
crew tool rm <name|id>                                             Removed tool <name>
```

Closing a task trashes its copy and deletes `task/<id>` in each repo unless that branch is not merged
yet, handed (`crew task hand`) or not. Removing a workstream closes its tasks; a repo with a live
scratch copy cannot leave its workstream.
