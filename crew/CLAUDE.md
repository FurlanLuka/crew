# The CLI (Go)

- **Import order.** `dev` and `project` cannot import `workspace`, `workspace` cannot import `voice`, `task` cannot
  import `workspace`. What needs both sides lives in the higher package or in `main`, which passes it in.
- **`workspace.Resolve(ref)` reads once** and returns every repo with its path and config. Commands go through
  `mustResolve`; do not call `project.Get` in a loop.
- **Workspace files change only through `workspace.Update`**, which locks: setup runners write at the same time.
  Code that already holds the lock must not call it again. With a ref in hand use `updateFor`: a `check/<name>`
  target has no workspace file.
- **Refs**: `/` for people (`Ref.String()`, `dev.DisplayRef`). `--` only in tmux names, hostnames and filenames.
- **A checkout's env files are the user's.** crew copies `.env` in once and reads them after that. Bindings and
  overrides go into the process's environment, never into a file.
- **Removal is a rename into the trash** (`trash.Put`), never an inline delete: a built checkout can be over 100 GB.

## Commands

- stdout under `--json`, `fix --print` and `export -` is the document alone; progress goes to `human`. An
  empty list is `[]`, never null. Lists without `--json` are tab-separated.
- What starts setup runners returns at once and takes `--wait`.
- A new command that removes something takes `--dry-run`. Not every old one does, and `crew trash empty --dry-run`
  still empties it: read the help before trusting the flag.
- A new noun for `rm` or `setup` is also a reserved project name (`reservedNames`).
- Say the state after every action.
- Only the launch view, `claude` and `open` may need a terminal. Everything else interactive is the page's.
- A read the page uses gets its `--json` shape pinned by a golden (`cmd_golden_test.go`).
- Every external command goes through `debug.Log`, logged before it runs, errors too.

## Tests

- `setupTestConfig(t)` points crew at a temp folder; nothing may touch the real `~/.crew`.
- tmux tests set their own `dev.ProxySessionName`, so a run never kills a live proxy, and skip without tmux.
- Setup runners run in the test's process (`inlineRunners`); `backgroundRunners` and `realRunners` when the timing or
  the spawn is what you test.
- Git tests use real repos (`initRepo`, `remoteAndClone`). Rendered text is compared whole.
