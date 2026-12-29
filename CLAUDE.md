<!-- Loaded into every session. Only what the code cannot say: words, decisions, rules that hold across files.
How one thing works belongs in a comment beside it. TestInstructionsStayShort caps the size; a new line that does not
fit takes an old one's place. -->
# crew

A manager for workstreams of repos: each has its own checkouts, dev servers on stable ports, and env bindings that
point the repos at each other. It is for any coding agent, so docs say "agent" unless they mean Claude Code itself.

- `crew/` is the CLI, in Go. It owns crew's records under `~/.crew`; the server keeps its own in
  `~/.crew/voiceos/`.
- `voiceos/` is crew's server, in Bun and TypeScript: the web page, Chat, with a Claude Code session per
  workstream and per task. It changes crew only by running the CLI.
- `skills/`, `agents/` and `.claude-plugin/` are the Claude Code plugin crew ships. `.claude/skills/` is for
  working on crew itself.
- `site/` is the website, and shows `docs/`.

`crew/CLAUDE.md` and `voiceos/CLAUDE.md` hold each half's own rules. Read the one you work in, both when a change
crosses over.

## Words

The words changed in 8.0 and the Go types did not:

| Say | Go type | It is |
|---|---|---|
| repo | `project.Project` | a git repo crew knows |
| project | `workspace.Workspace` | only the name workstreams are grouped under |
| workstream | `workspace.Worktree` | its own repos, checkouts, ports and overrides; the ref is `<project>/<workstream>` |
| main session | | the workstream's one session on the real checkouts and dev servers |
| task | `task.Task` | `<ref>#<n>`, beside the main session in a throwaway copy, never in the real checkouts instead |

- The page is **Chat**, the process is **crew's server**, and the session that sets crew up is **Setup**. What
  a user reads never says Voice OS; `voiceos`, the `voice` package and `os` in paths and routes keep their names.
- Example names in code, tests and docs are store-front, store-api, checkout-api, signals, admin and infra-ops,
  never a real product. The repo is public: no copied notes, logs or session names either.

## Decisions

- **Every feature is a command**, with a form that needs no prompt and a `--json`. The page only runs commands.
  Two exceptions: a phone's notifications, which only a tap on that phone may turn on, and Chat's own
  preferences (which sessions are active, their names and colors).
- **Warn, never block, when dev servers start.** crew states only what it knows itself: ports it gave out, repos it
  placed, URLs it handed over. The one refusal is a setup runner still at work on that workstream, since a server
  on top of a running install corrupts it.
- **Secrets stay out.** Binding values, override values, keys and links that sign in never reach a log, a
  commit or a voice provider. Names and sources may.
- **A task's guards and Setup's guard are nudges, not boundaries.** They stop accidents; the agent's shell is
  the developer's. Build nothing that relies on them.
- **The changelog is the developer's record.** An entry follows a piece of work, not a session, and tasks write to their
  workstream's. Recording asks no model; only the write-ups do, on the Claude login, and the developer's corrections
  win over them. Its words never reach a log or voice, and a backup leaves it out, so a restore cannot roll it back.
- **Comments say why, not what**: a constraint, a product reason, a trap.

## Between the two halves

- Versions mix: an older server keeps calling the new binary until it restarts, and remotes update after the main.
  So the old command words (`project`, `workspace`, `worktree`, `chat`, `voice …` and its hidden forms) and their
  `--json` shapes stay as they are. Today's server still lists through some of them.
- `voiceos/testdata/*.json` is written by Go (from `crew/`: `go test -run Golden . -update-golden`) and read by the
  page's tests. `voiceos/test/fixtures/shared/` is read by both. Change both sides together.
- The server reads some of crew's own lines, "not found" and a renamed workstream's among them
  (`voiceos/src/shared/crew-lines.ts`): reworded, a session no longer ends, or follows its new name.
- A command the page runs is a variant in `voiceos/src/crew/commands.ts` with a sample in `setup-argv.json`.
- A new destructive command is checked against `voiceos/src/sessions/crew-guard.ts`, or Setup may run it without
  asking. It knows `crew rm …`, but takes `--dry-run` there as harmless unless told otherwise.

## What changes together

- A command: `crew/internal/help/help.go`, then its usage line and output format in `skills/crew/` (`SKILL.md` for
  the everyday part, `references/` for the rest), then `docs/commands.md`, which is generated: from `crew/`,
  `UPDATE_DOCS=1 go test ./internal/help -run TestCommandsDocIsCurrent`.
- Chat's slash commands, or what its voice actions answer to: `docs/guides/chat-commands.md`, by hand.
- Behaviour a user sees: the guides in `docs/guides/`, `docs/concepts.md`, the README, `agents/crew.md` and
  `skills/*/SKILL.md`, all by hand.
- Anything in `skills/` or `agents/`: `version` in `.claude-plugin/plugin.json`. An installed plugin only updates
  when it moves.

## Checks

```bash
cd crew && go build -o /tmp/crew . && go vet ./... && go test ./...
cd voiceos && bun run check && bun run typecheck && bunx tsc --noEmit && bun test src evals && bun test test/ui
```

- Name the folders: a bare `bun test` also picks up the live tests.
- Go's test cache does not see files outside `crew/`. After editing a CLAUDE.md, `skills/`, `docs/commands.md` or
  anything the server's tests share, add `-count=1`.
- `bun evals/run.ts` and `test/live` cost money. Never run them unasked, never in CI.
- Live checks run under a throwaway `HOME` with its own `TMUX_TMPDIR`, or `crew server stop` stops the real server.
  `CONTRIBUTING.md` has the lines.

## Where to look

- How the server is built, its API, remotes and files on disk: `voiceos/README.md`
- What the user is told: `docs/concepts.md`, `docs/guides/`
- Releasing, or putting a build on the developer's machines: the `release` skill
