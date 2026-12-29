# crew

CLI workstream manager for coding agents, with a web page for setting it up and talking to its
sessions (Claude Code gets the launch extras and the plugin; the CLI is agent-agnostic — docs
say "agent" unless the thing is literally Claude).
A workstream is a set of repos in one isolated checkout with stable dev-server ports and env
bindings that point the repos at each other, one main session, and the tasks it hands out;
projects only group workstreams. Go, Bubbletea, module `github.com/FurlanLuka/crew/crew`, source under `crew/`.
Agent-first: every action is a command with a non-interactive form and `--json`; crew's page
(Chat, served by `voiceos/`) composes them, and the one TUI left launches Claude. Example names in code, tests and docs are the generic store-front / store-api /
checkout-api / signals / admin / infra-ops set — never a real product.

## Model

Words (8.0): **repo** is a git repo in the pool (the Go type is still `project.Project`);
**project** is only the name workstreams are grouped under (the Go type is still
`workspace.Workspace`, one file per project); **workstream** is a `workspace.Worktree`
record with its own repos; **main session** is the workstream's one session with the real
checkout and dev servers; **task** is `<ref>#<n>`. The old command words (`project`,
`workspace`, `worktree`, `chat`) stay as aliases (`oldWordNote`, one note at a tty) and their
7.x `--json` shapes stay pinned by goldens, because a 7.x Voice OS keeps calling the new binary
until it restarts. `voice discord` and `voice notes` are the exception: removed, so it gets an
error for them.

- **Repo** — a git repo in the global pool (`~/.crew/projects.json`): name, path, dev servers,
  **bindings**, an optional **setup** command and an optional **env command** (`EnvCmd`,
  `--env-cmd`): `exec.SetupSteps(dir, setup, envCmd)` = `mise install?` → the install →
  `env: <cmd>`, so the env command is one more setup step with the same streaming, evidence
  and failure rules; the `.env` copy at checkout is the baseline it overwrites. **The git
  remote is the identity, the path is where crew keeps the clone.** `add repo <name>
  <url>` (alias `add project`) (`exec.IsGitURL`: full URLs only) clones under `config.ProjectsDir`
  (`~/.crew/projects/<name>`, `project.CrewOwned`); `--path=<dir>` adopts a checkout the
  user already has (a bare path is refused — `addProjectTarget`). The remote is never
  stored: `project.RemoteOf(p)` = `exec.OriginURL(p.Path)`, read when asked (`ls projects`
  third column, export, import matching), so it cannot drift from the clone; equality is by
  `exec.RepoKey` (transport, `user@`, `.git`, trailing `/` stripped, scp form folded, host
  lower-cased). `project.CloneAllowed(name)` is the one clone-dir rule for add and import.
  `rm repo <name>` (alias `rm project`) is `workspace.RemoveFromPool(name, TrashClone|KeepClone)`
  (`pool.go`): `PoolRemovalAllowed` (in no workstream — `WorkstreamsWith` names them, each
  with its `crew rm repo <ref> <repo>` — no check kept; always, `--keep-clone` included) → `project.Remove` → a crew-owned clone to the trash unless kept, an adopted
  path never moved; `PoolRemovalLine` is the one wording, printed by the CLI.
  `--purge` still parses (a note, then the default). `rm project <name>` (the pre-8.0 spelling of
  `rm repo <name>`) is refused when `<name>` is also a project with workstreams
  (`rmProjectAmbiguity`, naming `crew rm <name>` and `crew rm repo <name>`); bare `crew rm
  <project> [--dry-run]` removes a project (`WorkspaceRemovalCost` for the dry run). `trash.Put` accepts `WorkspacesDir`
  or `ProjectsDir`.
- **Project** — `workspace.Workspace{Name, LegacyProjects, Worktrees}` in
  `~/.crew/workspaces/<project>.json`: only the name its workstreams are grouped under. It
  exists while it has a workstream — no command creates one (`AddWorkstream` makes the file
  for the first, `ensureProjectFile`), and removing its last workstream deletes the file.
  `LegacyProjects` (`json:"projects"`) is the pre-8.0 shared repo list: `Load` copies it onto
  each worktree in memory, so nothing else reads it. `AllMembers` is every repo any of its
  workstreams holds, once (the bases table, `ls workspaces`). `CreateWith(name, specs, opts)`
  = `Create` + `AddProjects` — only the pre-8.0 `add workspace` alias creates through it.
- **Workstream** — `workspace.Worktree{Name, Was, Projects, Dir, Title, Created, Overrides, Ports,
  Health}`: its own repos (`Projects`, each `worktree` (default) or `direct` —
  `WorkspaceProject{Name, Mode}`, `ModeLabel`; `ownMembers(wt)` reads them, falling back to
  the legacy list for an un-migrated file), or a folder (`Dir`, no repos: its sessions and
  tasks run there; `Title` is its given name). `crew add workstream <project>/<name> [<repo>…]
  [--like=<ref>] [--dir=<folder>] [--name=<title>] [--direct] [--pull] [--wait]` is `AddWorkstream(ref,
  WorkstreamSpec{Repos, Like, Dir, Title}, opts)` (every check before anything is written,
  then the runners); `--like` copies another's repos and overrides. `add|rm repo <ref> <repo>`
  (`AddRepos`, `RemoveRepo`), `rm workstream [--dry-run]` (its tasks closed first and counted
  in the cost; `cmd_rm_cost.go` says when it is the project's last), `ls workstreams [--json]`
  (`cmd_workstream.go`), `rename workstream`. Direct mode has one owner per repo, keyed by full
  ref: `directRefusal` (pure) is the one reading of why a repo cannot join directly,
  `validateSpecs` reads it. Checkouts at `~/.crew/workspaces/<project>/<workstream>/<repo>`,
  branch `crew/<project>/<workstream>/<repo>`. Owns its **overrides** and its reserved
  **ports**. Everything crew keys per running unit — route
  file, log dir, tmux session, prompt, `.code-workspace` — is keyed by the worktree's
  **slug** `<ws>--<wt>` (`dev.Slug`, a distinct type so a bare workspace name cannot reach
  those helpers). `RenameWorktree` (`rename.go`) is the one way a name changes: under the
  workspace file's lock, `renameAllowed` (shape, records, no branch collision, nothing of
  crew's alive, the resume rule) → `moveCheckouts` (the migration's move generalized to
  any from/to ref: git worktree move, the crew branch renamed in place or in the repo,
  venv relocation, mise trust) → `moveSlugArtifacts` (setup and dev logs move, never
  merge; routes/prompt/.code-workspace dropped for both slugs) → the record last. `Worktree.Was` keeps the names it had: a ref naming one is refused with the
  new name, until another workstream takes the old one (`dropReusedNames`).
- **Ref** — how the user names a workstream: `<project>/<workstream>`, or bare `<project>` when it
  has one; a task is `<ref>#<n>`. The Go fields keep the old names (`Ref{Workspace, Worktree}`).
  `/` is user-facing; `--` appears only where crew does not render (hostnames, filenames,
  tmux). Anything printed for a human goes through `dev.DisplayRef`.
- **Binding** — `{var, value, server?}` on a project. `value` is a template over `{{proj[/server]}}`
  (`http://localhost:<port>`), `{{proj[/server].host}}` (`localhost:<port>`),
  `{{proj[/server].port}}`, `{{worktree}}`, `{{workspace}}`; the server is optional when the
  target has one. `{{url:X}}` / `{{port:X}}` is the pre-2.1 spelling — still parsed, never
  written; `dev.TokenFor` is the one place that spells a token. `dev.ParseTokens` is the one
  grammar (a malformed token is an error there, not a kind nobody expands), used by both
  the validator (`project.ValidateBinding`) and the resolver. `server` is the **scope**:
  empty = project-wide (every server of the project; old files read unchanged), set = that
  server alone (`crew add binding <p>/<server> …`; `ValidateBinding` checks it through
  `project.FindServer`). Identity is `dev.BindingKey{var, server}` (`Binding.Key()`,
  `Resolution.Key()`): a scoped and a project-wide binding coexist on a var, `AddBinding`
  replaces by key (`upsertBinding`), `RemoveBinding(proj, key)` (`dropBinding` names the
  scoped siblings when the bare form misses). `ResolveBindings` stays one row per binding
  (`Resolution.Server`; a scope naming a server the project no longer has resolves as
  unresolved "no dev server"); `dev.EnvFor(rows, ProjectServer)` is the pure effective set
  for one window — a scoped row replaces the project-wide row of the same var in place,
  unresolved included (no fallback); `Server == ""` is the project-wide set. Both start
  sites inject `EnvFor` per window; `crew env|run <ref> <p>[/<server>]` go through
  `resolveTarget` (`cmd_run.go`) — bare `<p>` stdout is the project-wide set, the stderr
  table labels rows `VAR (server)` (`Resolution.Label()`, the one label rule) and names
  the per-server form. Conflicts count a var as injected only when every server gets it
  (`injectedEverywhere`). `crew dev rm <p> <s>` drops the server's scoped bindings; `dev add --rename`
  (`project.RenameDevServer`) keeps the server's place, re-scopes them and rewrites every
  pool binding whose tokens name it (`retarget`, through `ParseTokens`/`TokenFor`). Precedence
  per variable: worktree override > scoped binding (its server) > project-wide binding >
  left alone; overrides stay per var (`VAR`, `proj.VAR` — no scoped keys). A template that
  only partly expands is discarded whole. Resolved values are injected as `export`s ahead
  of `PORT=` in the tmux command; env files are read (scan — under the server's `Dir` for a
  scoped scan; conflict warning), never written.
- **Ports** are always allocated by crew and remembered per worktree (`Worktree.Ports`), so a
  restart lands on the same ones. The configured `--port` is reference only; a server with
  none (`DevServer.Port == 0`, `Listens()`, `PortLabel()`) is a process that does not
  listen: `AllocatePorts` gives it 0, `ServerCommand` sets no `PORT`, the route has no URL
  and is never proxied (`Route.Listens`), `IndexPorts` leaves it out so a token aimed at it
  is unresolved (`has no port`, `TemplateContext.Portless`), and the smoke's `reached`
  takes alive as the verdict. `--proxy` is
  opt-in; default URLs are `localhost:<port>`.
- **Bundle** (`Version` 3 exports workstreams, each with its repos; v2 still imports) — `crew export` writes repos by remote (`Exported{Project
  with Path blanked, Remote}` — no path; `WithoutRemote` names the config-only ones, said
  through `human` and as `no_remote` in `--json`) and workspace *membership* (projects
  and modes) to one JSON file; never worktrees, ports or overrides. A v1 bundle still
  reads (its path is only a hint in a `missing` row); a v1 crew refuses a v2 bundle.
  `crew import --plan` (and bare `import`) prints `transfer.PlanRows` — `exists` (same
  remote by `RepoKey`, or nothing to compare) · `other remote` · `clone` (into `ClonePath(name)`) · `found` (a checkout of that remote already under the scan roots: `MarkFound` over
  `ScanCheckouts`, run only by the plan, only when something would clone; imports never scan) · `blocked` (that dir is taken) ·
  `missing` (no remote) · `ready`/`needs`. `Inspect` reads the pool once
  (`ProjectStatus{Exists, Local, LocalRemote, CloneDirTaken}`). **One decision for every
  import:** `decide(p, remote, st, opts)` (pure, `decide.go`) → `Keep | Record |
  Clone | Adopt` — exists without `--replace` keeps; a given `--path` adopts; same remote
  records on the local path (config sync, no clone); no remote refuses; else clone under
  the imported name — and `applyDecision` runs it: name validated first, `CloneAllowed`,
  an other-remote replace refused while `WorkspacesWith` is non-empty, then clone, then
  record. `ApplyProject(b, plan, name, ProjectOptions{Path, Replace, Name, Setup, EnvCmd})`
  goes through them; `classify(st, remote)
  situation` (`decide.go`) is the one reading behind the plan row and `decide`'s
  config-sync rule (a config-only export — no remote in the bundle —
  of a project here records like a same-remote one). `Inspect` also records each local
  project's workspaces (`membership()`, the workspace files read once); `--all` refuses up
  front on `Refusals(b, plan, o)` — blocked or missing rows, and under `--replace` an
  `other remote` row for a project in a workspace — and clones nothing until the list is
  clean; `AllRows` is its loop, a failed row exits 1. A workspace import
  (`ImportWorkspace(m, CheckoutOptions) (ref, started, err)`) is one
  `workspace.AddWorkstream` per bundle workstream (a v2 bundle is one, `main`) — every
  repo checked before anything is written, then the runners; `WorkspaceRow(name, started, health, waited, err)` is the row;
  `BaseStatuses`/`UpdateBases` give the callers the base table and `--pull` (`crew ls
  bases <ws> [--json]` is the table alone, `FormatBaseStatuses` its text). `crew export -` /
  `crew import -` are the bundle on stdout / stdin (`transfer.Encode`/`Decode`), bare
  `import` is `--plan`, and `RenameWarning` names the bindings an `--name` import leaves
  behind. `transfer` sits above `project` and `workspace`; only `main` imports it.
- **Setup runners** (`setup_job.go`) — a worktree is made one project at a time, each by
  its own runner: `StartSetup(ref, []ProjectJob{project, install, smoke})` pre-flights
  (members, no live runner for those projects), reserves every server's port
  (`reservePorts`), clears those projects' recorded issues, writes a stub result per
  project and spawns one runner each through `SpawnRunner` (a var; default
  `spawnTmuxRunner` = a window of `crew-setup-<slug>` created *with its command*, so it
  closes when the runner exits and the session goes with the last one; tests swap in an
  in-process run). The window runs `HOME=<quoted> <exec.CrewBinary> _setup <ref>
  <project> [--no-install] [--no-smoke]` (`runnerCommand`, pure) — HOME explicit because
  the tmux server's env is not the caller's. `crew _setup` (`cmd_setup_runner.go`) is
  `NewRunner` + a SIGHUP/SIGTERM trap → `Runner.Abort` + `Runner.Run`: checkout (skipped
  when present / direct) → install (`exec.RunSetup` streaming to the runner log) → smoke of
  *its own* servers → `recordMerged` its project's issues. A stage that fails ends the run.
  Result file `~/.crew/setup/<slug>/<project>.json` (`RunResult{pid, started_at, done,
  aborted, steps[{name, status, took_ms, detail}], issues}`, atomic writes) after every
  step; runner log `<project>.log`; smoke logs `<project>-<server>.log` (never the dev log
  path). `SetupStatus` derives `ProjectState` (`starting|running|ok|failed|interrupted`)
  from file + pid (`deriveProjectState`, pure; liveness is `kill(pid, 0)`, never the pane)
  and records a vanished runner as interrupted (`markInterrupted`). `Status.ExitCode()`: 2
  while any runner is alive, 1 stopped with a failure, 0. `WaitSetup`/`WatchSetup` poll.
  Smoke per project: `dev.StartProjectServers` (windows `<project>/<server>` of the setup
  session on the reserved ports, env resolved as `dev.Start` does, no routes file) →
  `waitRoutes(session, …)` → `dev.StopWindows` (pane sweep, idle session killed). Each
  server is smoked alone — a sibling's URL resolves but nothing answers; docs say so.
  Pre-2.0 flat refs take `runFlat` (synchronous, no smoke, nothing recorded).
- **Health** — `Worktree.Health {at, issues[{stage, project, server, reason, detail}]}` is
  what the last check found wrong: stages `checkout`, `install` (30-line `StepError` tail),
  `smoke` (`evidenceTail` log lines) with `reason` `died` or `not listening`. Absent =
  verified. `AddWorktree` = `addWorktreeRecord` (validate, record the worktree with its
  overrides) + `StartSetup(all)`; `DuplicateWorktree` records the source's overrides first;
  `Verify(res, opts, only)` = `StartSetup(verifyJobs(...))` (install only where the checkout
  is missing or its install failed, smoke everywhere; `only` filters); `Setup` = installs
  forced. `AddProjects` (the `add workspace <ws> <p>…` path) validates every spec, records
  the members under `Update`, then `StartSetup(new)` per worktree (smoke off where servers
  run) and returns the refs. All return once the runners are spawned; the CLI's `--wait`
  is `watchSetup`. Every read-modify-write of a workspace file goes through `store.Update`
  (flock on `<ws>.json.lock` + atomic rename; `updateWorktree` narrows it) — the runners of
  one worktree record concurrently. `recordMerged` replaces one project's issues, nil when
  nothing remains. Cleared only by a passing runner — never by `dev start`;
  `RemoveProject` drops the removed project's issues (and refuses while a runner is alive).
  `crew fix` = `FixCommandFor(res, health, anomalies)`: the orientation prompt plus
  `RenderFixPrompt`, always passed, from the worktree root when a checkout is missing;
  `--print` (or no tty) writes the prompt to stdout; with servers running, `MergeHealth`
  adds what `CheckServers` finds.
- **Smoke / check** — `SmokeResult{alive, listening, referenced, port, took_ms}` →
  `State()`: `SmokeOK`, `SmokeDied`, `SmokeUnreached` (runs, nothing listens, a binding
  points at it — a failure), `SmokeIdle` (same but nobody points at it — a note).
  `referencedIn` walks the pool's bindings through `dev.ParseTokens`. `waitForServers` is
  the loop, pure over a `look`: every tick each undecided server is looked at; listening or
  idle-alive → done, dead → done (a pane never seen busy only after a 4 s `deadGrace`
  counted from the shell accepting the command — `shellNotReady`: fewer than two
  newlines in the pane log means the pty has echoed the sent keys but the shell has not
  finished its rc files; nothing it runs meanwhile counts as the server, and both the
  grace and the `SmokeCeiling` run from that moment, with a shell still quiet at twice
  the ceiling given up on),
  referenced-not-listening → `SmokeUnreached` at `SmokeCeiling` (60 s, a var tests
  shorten). `waitRoutes(session, routes, window, logFor, ceiling)` is the I/O around it —
  the dev session (`waitDevRoutes`) and a runner's smoke lay windows and logs out
  differently. `CheckServers` = one look; `WaitServers` = the loop over what runs (`dev
  check --wait`). `exec.TmuxPaneBusy` reads `pane_current_command`, so a server whose
  command is `sh -c …` reads as an idle shell.
  `portOpen` dials 127.0.0.1 then [::1].
- **Orientation prompt** — `RenderPrompt` is injected on every launch (`crew claude`, `crew
  edit`, the page, `FixCommandFor`), single project or not; it ends with `renderCrewSection`
  (the ref, the `crew dev/env/run/fix` lines). `CREW_REF=<ws>/<wt>` is exported in both launch
  paths (`buildClaudeParts`, `exec.ClaudeTask.Ref`).
- **Proxy** — one tmux session `dev.ProxySessionName` (a var: tests use their own name), its
  launch settings in `~/.crew/dev-proxy.json` (`proxyState{domain, port, error}`);
  `EnsureProxy` relaunches on a settings mismatch, a recorded exit error, or no record, and
  says whether it launched: only a launched proxy gets `ProxyTLSWarning`'s `tlsStartWait`
  (8 s) to bind HTTPS — `crew server` runs that wait beside its health loop, never ahead of it;
  `crew dev _proxy` records its exit error (`RecordProxyError`). `proxyAnswers` is an HTTP
  GET that must return crew's own status page (`proxyPageMarker`) — a bare dial passes
  against a foreign server on the port; macOS lets two SO_REUSEADDR listeners share one.
  `StartResult.Warnings` carries "not answering" (warn, never block). `crew dev proxy
  status|stop`, `InspectProxy`.
- **Non-interactive everywhere.** `crew fix --print`, `dev setup [--apply --port]` (no
  prompts), `migrate --yes`, `uninstall --yes`, `debug --tail=N`, `dev logs --lines=N`,
  `dev check`, `import --plan|project|workspace|--all` (`-` = stdin), `setup status [--wait]`, `setup
  logs --lines=N`, `add project --scan`, `add binding … --dry-run`, `ls bindings --preview`,
  `ls bases`, `rm worktree|workspace … --dry-run`, `check repo --status`, `update --check`,
  `export -` (stdout); every creating command returns at once and takes `--wait`. `human` (`main.go`) is where
  progress and narration go: stdout normally, stderr under `--json` (and under `fix
  --print`) so the document on stdout stays parseable. Empty lists marshal as `[]`, never
  null. `add workspace <ws> <p>…` creates the workspace when missing (`CreateWith`).
- **Removal never deletes inline.** `cleanupWorktree` is the one teardown primitive: it
  renames the checkout into `~/.crew/trash` (`trash.Put`, which refuses anything outside
  `WorkspacesDir`), prunes git, deletes the `crew/<ws>/<wt>/<project>` branch (crew's
  namespace; commits not on the base are counted into the debug log and stay in the reflog),
  and a detached `rm -rf` clears the trash — a full build in a checkout can be 100+ GB. `main` sweeps leftovers on every start; Settings shows the size and
  can empty it.
- **Check** — `crew check repo <name>` (`check project`, its pre-8.0 spelling) proves a repo reproduces from nothing: the
  target `check/<name>` (`CheckWorkspace` is reserved in `Create` only, so `ParseRef`
  passes), checkout at `~/.crew/workspaces/check/<name>/<name>`, slug `check--<name>`,
  record `~/.crew/checks/<name>.json` = `Check{project, at, worktree}` with the `Worktree`
  struct embedded (ports, health, overrides for free). One store seam: `loadFor(ref)` /
  `updateFor(ref, fn)` return the workspace file or, for a check ref, the record shaped as
  a one-project, one-worktree `Workspace` — every ref-keyed path (`Resolve`, the runner,
  `ReadStatus`, `clearIssues`, `updateWorktree`, `Setup`, `Verify`) goes through them, so
  the runner, `setup status|logs`, `fix`, `verify`, the page and overrides work on a check
  unchanged; name-keyed CRUD and lists stay on `Load`/`Update` and never see one
  (`cmdLsWorktrees` appends `ListChecks` rows itself). `StartCheck` replaces a kept check
  from nothing (checkout trashed, scratch branch deleted); `checkVerdict`, run by
  `SetupStatus`, applies a clean verdict: `FinishCheck` (idempotent under the record's
  lock, waits ≤2 s for the runner pid) trashes the checkout, deletes the branch, removes
  the record and **keeps** `setup/check--<name>` so a later poll still sees ✓. A failure
  keeps the target locked with its evidence; `RemoveWorktree("check", name)` →
  `RemoveCheck`. `Addressable(ref)` is what the `crew <ref>` shortcut asks.
- **Tasks** — `internal/task` (data, pure rules, scratch git; never imports `workspace`) +
  `workspace/tasks.go` (what needs the workstream's repos) + `cmd_task.go` (`cmd_task_flags.go` the flag reading, `cmd_task_hook.go` the hook). One file per
  workstream `~/.crew/tasks/<slug>.json` `{next, tasks}` under flock (`task.Update`); a task is
  `<ref>#<n>` (`ParseTaskRef`, numbers never reused) with a random 6-hex `id` naming its copy (and `fork_main`, which only the server reads)
  `~/.crew/tasks/scratch/<id>/<repo>` (a git worktree of every member from the main checkout's
  HEAD on `task/<id>`; nothing else — no `.env`, install or ports; `MakeScratch` rolls back a
  partial copy; a repo-less workstream works in its `Dir`). Rules in `rules.go`, table-tested:
  `Reopen` (all a closed task takes besides its report), `Claim` (a live owner's run, budget = `Spent+Run` vs
  `Limit`, rounds → refused, a limit sets `needs_you`; a `resume` claim counts no round and only
  the budget stops it), `Apply` (one `crew task set` edit, whole or not at all: a closed task takes
  only `Reported`/detach, text over `Limits` — `limits.go`, the numbers of
  `voiceos/test/fixtures/shared/task-limits.json` — refused; `ReportTitle` truncates), `Release`/`Reconcile` (a dead owner →
  needs_you "Interrupted", run on every read), `Close` (a `From` sender owes a `Report`),
  `BranchesToDelete` (only merged ones, handed or not), `HandOver`. `CloseTask`
  trashes the copy, deletes branches by that rule and delivers the report as a done task
  (`About` = the closed one) in the sender's workstream when it is local, else leaves it
  pending for the server. `crew task worktree create|remove` is the WorktreeCreate/Remove hook
  (stdin JSON, task from `CREW_TASK`, create prints the folder; contract pinned by
  `voiceos/test/fixtures/shared/task-hook.json`); the server runs create itself (stdin `{}`) before a
  task's Claude starts and starts it in that folder — never the real checkouts; a failure refuses
  the start and releases the claim. The server holds a task's claim only while a turn runs: an idle turn end is `crew task stop --idle` (a task left Working → needs_you, waiting for words) and the next words claim again with `crew task start --resume`, so `--rounds` counts fresh starts, never turns; `task stop --run=<id>` releases only that claim. `--attached=<pid>` marks the server worker holding the task's session open (`--detached` clears it; a dead pid counts as detached): `task close`, `rm workstream`/`rm <project>` (`refuseRunningTasks`) and `rename workstream` refuse while it is alive. Under `CREW_TASK`, `--budget`, `--rounds`,
  `--spent-run`, `--about`, `--reported` and `--attached` are refused (`taskSetRefusal`, pure). That
  is an accepted risk, a nudge and not a boundary: the agent's own session could edit the task file
  directly; nothing crew enforces is built on it. A report is left once per closing (`AboutClosed`,
  `FindReport`); a local sender that is gone settles the report and the close says so. Removing a workstream closes its tasks first (`closeTasksOf`),
  rename moves the file (`task.Move` marks it `moved_from`: a file at the new slug is adopted only
  when so marked — a resumed rename — never a removed workstream's leftover) and points every local
  task's `From`/`Report.To`/`About` naming the old ref at the new one (`renameTaskRefs`, raw JSON
  patched, after the record is written; the mark is cleared only once every file took it). A rename
  stopped after its record is finished by `finishRename` — on the next `crew rename` of that
  workstream (which refuses, naming what is pending, while it cannot finish) and in housekeeping's
  sweep (`FinishRenames`), never on a read, always under the workspace file's lock
  (`finishRenameLocked`); `task close` finishes one away from its sender before calling it gone. A
  task file that cannot be parsed is skipped (logged), one that will not take the write keeps the
  rename pending, named in the refusal. An old name that is a workstream again keeps its refs.
  `crew rename` warns that tasks on other machines may still report to the old name on a main with
  machines listed or a machine with `~/.crew/voiceos/remote/`. `rm repo` refuses while a copy of it exists (`ScratchCopiesOf`),
  housekeeping sweeps task files of gone workstreams and unrecorded copies older than an hour,
  restore trashes every copy. `trash.Put` accepts `config.ScratchDir()`.
- **Tools** — `internal/tool`: `~/.crew/tools.json` `[{id, name, prompt, last}]`, names unique
  in any case, `last` = `main|task` (where it ran last; picked when used). `crew tool …`.
- **Changelog** — `internal/changelog` (records and pure rules, never imports `workspace`) + `workspace/changelog.go`
  + `cmd_changelog.go`; the server's half is `voiceos/src/changelog/`. One per workstream, tasks included,
  `~/.crew/changelog/<slug>/`: `changelog.json` (the only commit point, it holds the committed length of the
  items) and `items-<g>.jsonl` (append-only; `rm` writes the next generation without the words), under
  `<slug>.lock`, 0700/0600. An entry follows a piece of work, not a session. **Recording asks no model:** the
  server maps what a session says and does to events (`read-events.ts`) and hands them over in batches (`crew
  changelog _record`, `Record`, pure; a repeated batch id changes nothing). Which entry they belong to is the
  session's own word: each message carries a reminder (`reminder.ts`) and each reply a mark (`shared/work-marks.ts`:
  same, aside, new, back), both stripped before anything shows them; words wait for the mark of the
  turn that answers them. Leaving an entry sets it `closing`. **Write-ups:** `_due` hands out entries that are closing, have 40
  new items or were quiet for 15 minutes; the server's `writer.ts` has Sonnet word them through the Agent SDK on the
  developer's Claude login (no tools, no settings, an empty folder), and `_write` applies one only at the
  revision it read. The developer's title, state and links win over it, and Merged/Released stand only when
  recorded. Every correction stores its inverse (`undo`, one level). Finished work continued is a new entry with
  `continues`, unfinished the same one. **Backfill** (`crew changelog backfill`, the page's “Add earlier conversations”): `internal/transcript` finds the conversations Claude Code still has of the
  workstream's folders (old names and task copies too), `File.Backfill` holds those asked for, `_due` hands out one at a time as `past`
  after what is due, `past.ts` reads its file up to where recording began and has Sonnet sort the developer's messages into pieces, and `_import`
  files each as a closing entry, so the ordinary write-up words and links it. A conversation is read once (`PastRead`), up to where recording it began (`Recorded`, which outlives a deleted entry). A rename moves the folder, a removal archives it as `<slug>~<time>` (read-only, still
  searched). One whose workstream went some other way (a restore of an older backup) stays in place for it to come back to,
  and is archived only when its name is taken again (`archiveLeftChangelogs`) or its project goes. No backup holds it, so a restore never rolls it back; housekeeping never touches it. Item text
  is the developer's words: never logged, and voice gets titles and states only. The card is
  `web/os/changelog/` (`tools/changelog-tools.tsx`), on main sessions alone; Setup and plain sessions have none.
- **Backup / restore** — `crew backup` (`internal/backup`: `Keeps` is the one rule for what is
  copied — never clones, checkouts, trash, logs, media, secrets, the changelog or other backups) copies crew's
  records and binaries to `~/.crew/backups/<ts>-<version>/` (manifest last). Every update keeps
  what it replaces under `~/.crew/bin/previous/<version>/` (`release.StashPrevious` from `crew
  update`, the same in the dev-push `InstallScript`, staged then renamed, three kept); the 8.0
  migration's backup is of `release.NewestBefore(8)`, else `backup.UnknownVersion` with no
  binaries. `crew restore [<id>] [--version=<v>]` (`cmd_restore.go`): `planRestore` refuses
  flat pre-2.0 backups (`FlatIn`) and a backup with no binaries and no release to download
  (`restoreVersion`, pure); then in tmux `crew-restore` (`crew _restore <id> --version=<v>`):
  stop servers → `TrashMadeSince` (checkouts per ref+repo and non-folder workstreams the
  current records have and the backup's do not — read before the records go back) →
  `backup.ApplyFiles` (writes, then deletes only `removedOnRestore`: schema, tools, tasks,
  project files) → binaries (`release.InstallFile`, or that release downloaded; the server
  stamp written) → each remote `restore --version=<v>` over SSH → `server start` if it was up.
  Status in `backups/<id>/restore.json`; `restoreVerdict` ends `--wait` when the session dies.
- **Housekeeping** — `internal/housekeeping`: `collect` → `plan(state, now, keep)` (pure)
  → `apply`; every path under `ConfigDir` or refused. Kinds `check` (failed, older than
  `KeepChecks` = 7 d, or passed and never looked at), `setup`/`logs`/`routes` of slugs with
  no worktree and no check (live slugs come from the records plus any slug whose dev or
  setup tmux session is alive — `liveSessions`, which for the voice slug adds the server's
  `voice.SessionName`/legacy name — never parsed back from the name), `lock` (no record behind
  it, older than an hour — creation holds the lock before the file exists), `trash`,
  `retired` (`voice.RetiredFiles`: the voice-off, speech-off and Discord status files
  earlier builds left; `journal/` stays), `prune` (`crew clean` only). `SweepOnStart(args)` in `main` runs it at most hourly
  (stamp `~/.crew/housekeeping.json`), never for `_setup`, `dev _proxy`, `clean`,
  `update` — those, and a start within the hour, get `trash.Sweep` alone; `uninstall`
  gets nothing. `crew clean
  [--dry-run]` prints `RenderReport` rows.
- **crew's server** — bare `crew` (`cmdBare`, `cmd_server.go`) starts it when it does not answer
  and opens its page: tmux only (`bareRequirements` — a missing `claude` is the page's to say),
  never a key prompt, `shouldOpenBrowser(openEnv)` (pure: tty, not `--json`, not SSH, a display
  on Linux) decides the browser for bare / `start` / `restart`, `serverLinkLines` prints the
  link (over SSH: the proxy's when `domain`/`server_ip` is set, else the `ssh -L` line), and a
  machine running `remote serve` gets `remoteMachineLine`, exit 0. `crew server …`
  (`cmdServer` → `serverDispatch`, bare = status) is the lifecycle and everything below;
  `crew voice …` (`cmdVoiceAlias`, bare = start) is the alias forever — the server and older
  machines call it (`voice _attach`, `voice _restart`, `voice logs --local`, the query
  socket) — with one stderr note only at a tty (`showAliasNote`). tmux sessions
  `crew-server` / `crew-server-remote` (`voice.SessionName`, `RemoteSessionName`), outside
  `crew-dev-*` so `crew dev stop` / `crew kill` never stop the page that asked;
  `LegacySessionName` (`crew-dev-os[-remote]`) is still read by `Inspect`/`Stop`/
  `EnsureRemote`, and `dev.IsServerSession` keeps all of them out of `sessionsToStop` and
  marks them `Kept` in `procs`; uninstall stops them by name. `voice.Restart`
  (`restart.go`) runs the stop and start in tmux `crew-restart` (`voice _restart`): a Claude that ends kills
  everything below it by parent, setsid or not, so a helper started from one dies with the server down;
  `-h`/`--help` after any `crew server` word prints its help and runs nothing (`serverHelpAsked`).
  `voice.PageURL()` is the page
  without its sign-in token — what a terminal line may print.
- **Chat** — `voiceos/` (Bun/TypeScript, its own README and tests) is crew's server; user-facing
  copy calls the process "crew's server". The page was called Voice OS until 8.1: the binary, the folder,
  the `voice` package and `os` (`src/os`, `src/web/os`, `/api/v1/os`) keep those names, and nothing a
  user reads does. Chat is the whole page: one Claude Code session per workstream and per task,
  clicked, typed or talked to, plus **Crew** (below), the always-present session that sets crew up, and
  cards that view what crew holds with a few add forms, each running one crew command. Sessions open
  their messages with `<spoken>` tags (the page shows the tag's text as the message's first line);
  the narrator in `voiceos/src/announce/` (`createAnnouncer` → `announce(event)`: a `turn_ended`
  event in, `{text, priority} | null` out) is live — with Claude Haiku and the `anthropic` key it
  words each finished turn a tab could get as news for Chat (`src/os/announce-feed.ts`). The session being talked with (voice on and
  not paused, its card in play: `LiveSession.isTalkingWith`) says its tagged lines itself, in full, as each tag closes mid-turn
  (`src/os/session-lines.ts`, `Os.sayLine`, Omnio's `The session says:` event); a line said is never
  news again at the turn's end, a newer one replaces an unsaid one of the same turn, and one whose card went is news. A question, permission or plan it opens is
  asked aloud the same way (`os/ask-lines.ts`: the one on screen, a permission by its kind and never its command), unless it is
  answered before it could be said. The page's `--json` reads are
  pinned by Go-written goldens in `voiceos/testdata/` (`cmd_golden_test.go`, `-update-golden`;
  `crew-lines.json` is crew's own mutation and refusal lines), and every argv it builds
  (`voiceos/test/fixtures/shared/setup-argv.json`) must walk `help.Root`
  (`TestSetupArgvWalkTheTree`). `crew server` owns its lifecycle like the proxy's
  (`internal/voice`); the binary is
  `~/.crew/bin/voiceos`, downloaded on the first start from the release of the same
  version (`internal/release.InstallBinary`, shared with `crew update`: staged beside, ad-hoc
  signed on macOS, then renamed over — never rewritten in place) with a `.version` stamp beside
  it; `crew update` refreshes it when the stamp differs and never restarts it.
  `voiceos/scripts/build-release.ts` builds the per-platform archives GoReleaser attaches
  (`release.extra_files`); `bun run install-dev` builds from source into the same path and drops
  the stamp. **Dev push** (`cmd_server_dev.go`, `internal/voice/devpush*.go`): `crew server dev push`
  from a checkout on any machine builds crew + the server per target (`DevPushTargets`: the main plus
  `ssh uname -sm` per remote; a remote asks the main through its query socket, `voice dev _targets`)
  as `dev-<sha>[-dirty-<hash>]`, then hands off to the main (`voice dev _handoff <version>` — no path; the main's link appends
  `--source=<id>`, never the remote; the main fetches `.crew/dev-push/<version>` from it) where `RunDevPush` runs detached in tmux `crew-voice-push`: gather a
  remote source's build over scp → stage + sha256 on every machine (a failure installs nothing) →
  `InstallScript` (chmod 755, codesign on macOS, and the new crew's `--version` must be this push's before the rename, else nothing is replaced; scp runs with `-p`) + restart in `RestartOrder` (other remotes, the main, the source last). Status in
  `~/.crew/voiceos/dev-push.json`. `release.IsDevBuild` (`dev`, `dev-*`) is the one dev rule; a
  `dev-<sha>` stamp is exact in `DecideDaemon`. `crew server start` checks tmux and `claude` first (`UnmetRequirements`) and hands the
  `claude` it found to the server (`VOICEOS_CLAUDE_BIN`): the tmux server's PATH is not the
  caller's. **Remote machines:** the same binary is a remote with `voiceos remote serve` (a
  daemon in tmux `crew-server-remote`, its own `~/.crew/voiceos/remote/`, a 0600 unix socket) that
  runs only the session manager; `crew server remote` starts it, `crew voice _attach` (hidden, stdout
  is the link) is what a main runs over `ssh <host>`. The main keeps the one reducer: refs carry the
  machine (`vm1:store-front/main`, `shared/machine-ref.ts`), `remote/mapping.ts` routes hands
  effects and prefixes reports, and a reconnect is a snapshot the main reconciles (`remote/resync.ts`),
  never an event replay; unacked effects ride in the next hello. A remote behind the main's release is
  updated by the main (`crew update` over SSH, once per version; never a downgrade). `~/.crew/voiceos/machines.json` is
  the machine list (`crew server machines`, the page), watched by the running server; what a
  change could not do is `State.machineNotice`, shown on every screen until dismissed.
  **Phones** (`cmd_server_phones.go`, `internal/voice/phones.go`, `gateway/phones.ts`,
  `gateway/phone-page.ts`): `crew server phones [ls] | add [--name] | rm <id>` keep
  `~/.crew/voiceos/phones.json` (`{id, name, key_sha256, created}`, flocked + atomic; only the key's
  sha256 is kept, so `add` prints the link `<base>/phone/<key>` once). `phoneBase` (pure) picks the
  base: tailscale.json's url → the proxy when it answers for the server → localhost (`via`
  tailscale|proxy|local). `phones-seen.json` (`{id: {seen, device}}`) is the server's alone, so Go
  and TS never write one file. `/phone/<key>` never redirects (the saved app's address must keep the
  key): a known key gets the app's HTML, opened on Chat (`OsInstallGuide` first in a browser, the address kept until it is dismissed), with the session cookie (Secure when `isSecureRequest`), a
  per-key manifest (`/phone/<key>/manifest.webmanifest`, start_url and id the link, scope `/`),
  `apple-mobile-web-app-*` tags and the `/icons/*.png` (180/192/512, embedded); an unknown or revoked key gets a plain 401. `isAuthorized` accepts the
  main token or any key in phones.json, read per request, so `crew server phones rm` cuts a phone
  off on its next request. **Tailscale** (`internal/voice/tailscale.go`): `crew server tailscale
  [status] | serve | off`; the CLI is on PATH or inside the Mac app. `serve` refuses unless
  installed, running, signed in and HTTPS is on, then runs `tailscale serve --bg --https=443
  http://127.0.0.1:<port>` and writes `~/.crew/voiceos/tailscale.json` `{host, url}`; `off` removes
  it. `listAllowedOrigins` is re-evaluated per check and adds `https://<host>` from it.
  **Notifications** (`voiceos/src/push/`, `web/push/`, `/api/v1/push`): Web Push for a phone signed in with its
  own key, turned on there only, over HTTPS. `api/needs.ts` holds the rules Home's
  list (`web/os/needs.ts`) and the phone's (`push/push-needs.ts`) share (`push/push-needs-home.spec.ts` holds them together); the phone's leaves some out on purpose,
  listed at its top. A need waits 5 s from when crew first listed it (60 s while any page says it is on
  its device's screen, the `on_screen` frame), is tried for as long as it is open unless
  the push service refuses it, and is told once a phone, over a restart too (`told` and `heard` in
  `~/.config/crew-voiceos/push.json`, 0600, outside what a backup copies). A notification says what is
  wanted, then what the session was at, in the session's own words (`push/push-about.ts`: its question, its last
  `<spoken>` line, a task's summary; no model); never a permission's or a blocked call's command, anything marked
  as code, a web address, a wanted secret's name, or a plan past its title. `isRevoked` forgets a phone only once phones.json could be read and lacks it.
  An address may name a session that is gone or not listed yet: `use-address.ts` waits, then says why and lands on Home.
  A phone gets the same Chat, laid out by the window (`web/small-screen.ts`, below); its address never
  follows the screen, whose back is a mark on the history entry (`use-phone-history.ts`).
  `web/phone.ts` is what the page knows of the device (a phone's link, an installed app, a large screen).
  An installed app in an iPad window has iPadOS's window controls over its top left corner, reported by no
  CSS inset: `use-window-controls.ts` marks `<html data-window-controls>` and `window-controls.css` moves every
  top bar clear of them. Settings → Phone and tablet
  (`os/settings/PhoneSettings.tsx`, `your-phone.ts`) is the QR code, the Tailscale checklist and Revoke, each a
  crew command.
  **Queries** (`cmd_server_query.go`, `internal/voice/query*.go`, `remote_query.go`): `crew server
  logs|debug-notes [show <n>]` are read-only, `parseQueryArgs` pure (unknown flags fail,
  times made absolute UTC where typed, `--lines` 1–1000), the path by `DecideRole` (`--local` →
  cockpit = main → daemon = remote → machines.json = main → alone). The main reads its own
  rotated log (`RotatedFiles`: base, `.1`…`.5`, all opened before any is read; `ts` prefix compared
  before decoding) and asks each remote `voice logs --local --json …` over SSH in parallel
  (`RemoteCrewCommand` quotes twice, same crew fallback as `remote/ssh.ts`; 20 s each;
  `classifyRemote` answered / older crew / unreachable), merged by time (`GatherLogs`). A remote
  asks the main through `~/.crew/voiceos/remote/query.sock` (`AskMain`: one line each way, 35 s),
  relays its stdout, stderr and code verbatim; with no main, logs fall back to its own files and
  debug notes fail. `main` is a reserved machine id. The socket lines are pinned by `voiceos/test/fixtures/shared/`.
  **Typed words** go to the session they were typed to and nowhere else: `planTypedSend`
  (`state/typed-send.ts`, pure, behind `api/act.ts`). "By the way"/"btw" to a working or blocked
  session asks aside (`state/delivery.ts`, `decideDelivery`). Typed words never answer what a session
  waits on: with a permission, plan, question or held `/clear`/`/compact` open (`state/asks.ts`,
  `isAwaitingButtons`; a blocked call is not one) they are refused and stay in the box, a "by the way"
  aside excepted (`holdsTypedWords`). A task whose workstream is gone is refused; `activate` refuses
  task refs (a crashed task's Restart is `task_start`).
  `state/refs.ts` matches written names (`findRefsByName`, `normalizeName`).
  Its keys live in `~/.config/crew-voiceos/*.key` (0600), never in the environment. `KeyNames` is
  Soniox alone (dictation); `OptionalKeyNames` are `jev` and `anthropic`, which only talking
  to Chat takes beside it, never asked for or reported missing. `crew server keys` lists both after
  Soniox's (`--json` marks them `optional`), so Settings → Voice shows each set or not set; the server
  reads them from their files only (no env name in `keyEnv`). What each is for, on the page:
  `web/key-info.ts`.
  `config.ts` `Keys` is `{ soniox, jev, anthropic }`, watched by `key-watcher.ts`.
  Settings → Voice and `crew server keys set` take any (on stdin), and `crew server start` at
  a tty asks for Soniox's when it is missing; Soniox's and Anthropic's are checked (`CheckKey`:
  401/403 is a rejection, anything else saves with a warning), Jev's is saved as given
  (it has no free check). Without Soniox's the mic is disabled and
  everything else works. The narrator eval (the one suite left, for Chat's news; its prompt changed in the 8.0 review,
  so it is due a run when the developer asks) costs money: never in CI, run locally when asked — the `voiceos-evals` project skill
  (`.claude/skills/voiceos-evals/`) has the command, cost and rules.
  **Chat API** (`voiceos/src/api/`, README "Chat API"): `/api/v1`, what the page runs on and what a
  front end other than the page can use — domain reads off the State (`read.ts`, field by field, never screen
  state), requests checked then dispatched as the page's own Actions (`act.ts`; a send follows
  `planTypedSend`'s rules — `409 ASK_WAITING` while an ask holds typed words, "by the way" aside, an
  inactive workstream's session activated; an answer names its ask, a stale one is `409
  ASK_NOT_OPEN`; an unreachable machine `503`, words to it queued; taking back queued words is
  `cancel_queued`), `/events` as SSE of id-only events diffed off two States (`events.ts`,
  `event-stream.ts`); the page's cookie or the token/phone key as a bearer (`http.ts`); zod shapes
  in `schema.ts`, field shapes in `shared/fields.ts`. Beyond the page's
  own actions it serves `GET /sessions/:ref/runs` (sub-agent transcripts, other sessions' asks of
  it), `GET /denials`, `POST /denials/:id/dismiss` (leave a blocked call blocked), `DELETE
  /sessions/:ref/attachments/:id` (take back a waiting file), `POST /tasks/:ref/reopen`, tools added, edited, deleted and run
  `where: main | task`, and `GET /status` (usage and the machine notice, `status_changed`; a dismissal names the notice's words); files are added through the page's
  `POST /api/attach`.
  **Chat** (`voiceos/src/web/os/`, route `/chat…`; the old `/voice…` and `/os…` open the matching screen, replaced in place): a
  workspace of cards in its own layout — the group in play is the big card (main pane: Home, a session,
  a task, All tasks, Sessions) and the card beside it (side pane, one `SIDE` slot: dev servers, a
  server's log, tasks, a task's details, closed tasks, tools, the changelog, Needs you, sub-agents); the left is the sidebar
  (`SessionRail`, over `rail.ts`, pure): Setup, then every active session in activation order, which never
  moves; the open one is marked in place. A row is two lines (title with its dot; state in its tone, then
  `subLineOf`), its workstream's tasks one line each under it, those not started behind a count ("3 to
  start"), handed-over ones left out, the open one always there. Sessions / All tasks (`ListButtons`) are at its foot.
  It is there on Home too, never during the first run, and gives way to a side card at ≤ 1100px; on a phone it is
  a strip of 150px chips with no tasks, not on Home nor held sideways. Without it the lists sit in the top bar.
  A task's row asks its session first (an ask, a blocked call), then crew's status. A row's own read is held to
  one a second while its session streams (`client.ts`, `rowMs`). A click there runs an open-by-ref action of whichever big card
  is there by then (`runOnAnyCard`), so every tool that can be the big card offers them (`registry.spec.ts`). What is parked has no list: Back focuses the newest parked group, ⌘Z and a toast's Undo undo.
  **Home** (`HomeCard.tsx`, `home.ts` pure) is where Chat starts, what the end of Sessions leads to (the wordmark opens Sessions) and where closing the last card
  lands: what you can do, each row an action its pane has (so its words work by voice too) or words left in Crew's box, and in the same card what needs you, what
  finished and what works. A session's
  Agents button counts its own running sub-agents (`session.subagents`) and opens `RunsCard`; nothing lists every session's. Every card is a
  tool (`tools/`: views, collections and mutations, `registry.ts` with the roots; names in
  `shared/os-tools.ts`, which the server's news uses too): clicks and voice take one path through
  this browser's session in crew's server (`src/os/`, below), which picks the action; the browser runs it against the chat API through `client.ts`, its one data door (reads
  cached by key, its actions, `/events`; `cache.ts`, pure, says which keys an event makes stale).
  Cards follow the cache live and report it back (`useLiveReport`), so voice reads what is shown; a
  click waits for its pane's last report to go (`PaneView`, `holdFor`), and every answer carries the
  id its sheet showed (`tools/dispatch.ts`), so a mutation refuses a click on what is no longer
  there. Always allow and a secret's approval are clicks only: said aloud they are refused (allow
  once, approve plan, deny and the confirmations stay voice-able), and a Deny, Keep planning or a
  redirect's No with no reason denies at once (an empty reason, which `reasonOf` drops). The chat
  API's `/events` sends `session_streamed {id}` for a change that touches only a session's draft or
  stream and `session_changed` for anything else; the tab's cache refetches only that session's
  keys on the first. **Voice is optional** (`shared/voice-keys.ts`, one rule for both sides): `canDictate` = Soniox, `canTalk` = all three;
  without `canTalk` there is no talk button and the server takes words only inside a dictation (`os/observer.ts`), whose line it closes
  itself, so no turn asks a provider without a key; without `canDictate` no mic, and `VoiceOffLine` offers the keys once. **Managing
  sessions** (`manage.ts` pure, `tools/manage-tools.tsx`, `tools/manage-mutations.ts`): a session's details (name, activate/deactivate,
  remove a plain one), Start a session (the machine first); a request that names its session opens a card that asks before
  it does anything, or picks between several. **Settings** (`tools/settings-tools.tsx`, `settings/`, `/chat/settings`, the gear): workstreams, repos, machines, phone, voice,
  what you can say (`say-examples.ts`, each example tied by a test to an action), updates, backups, addresses and proxy, disk, uninstall; keys and pairing links go
  through `/api/crew` and never enter a pane's data. **"/"** is `SlashMenu` over the shared `web/slash-commands.ts`. **One design at every
  size** (`web/small-screen.ts`, read live): small = ≤ 600 px wide, or short and touch; side cards then slide up from the bottom. No
  separate phone version. The page asks `GET /api/v1/os` which keys are missing, opens a session with `POST
  /api/v1/os/sessions` and talks to it on `/ws/os/:id`. It draws the page's own stream, ask sheets (each with the words that answer
  it), mode and model chips and attachments, fed by `adapt.ts`. `web/os/workspace/` is what the cards stand on (tools,
  collections, the session's client, microphone and speaker);
  what is said with a session in the big card and is no other request is its message, sent once they stop
  talking (`message-hold.ts`: 2 s with nothing new heard; Omnio cuts speech every few seconds by calling the tool, so its cuts end no
  message; words that go on within 1 s join it with no model asked; a click, a request or voice going off sends it first): the `send` action's text is `direct` (`param.text(…, { direct })`, `takesSpeech` in
  `composer.ts`: no ask open, not inactive). `rules/direct.ts` (pure) says which words those are, after
  Jev; `session/message.ts` sends them verbatim (outcome `delivered`, said back by nobody) or hands
  them to the page (`unsent`, `keepWords`), which puts them in the box. While a pane takes
  speech, heard turns run one after another in the order they were said (`word-order.ts`), so words
  after "open signals" go to signals, and a message leaves no undo step; Omnio's own wording of one is
  never sent. A view's `observed` lines (a task's summary, the developer's last message, the last spoken
  lines) go to Omnio alone (`observedScreenOf`), never to Jev or Haiku.
  **Actions that must be asked for** (`ActionSpec`): `said` lists phrases of which one must be heard before Jev is offered the action (`rules/asked-for.ts`;
  adding a task, so words for the session never make one), and such an action never runs on the voice model's own wording; with a session taking
  speech the request must open with the phrase (`isAskedOfChat`): "can you create a task …", "create a task for this" or one deep in a message goes to that session; a text param's `question` is asked
  when its value is missing, and the next heard words are the value; `reply: 'yes' | 'no'` lets a bare yes or no reach a card that was just opened by voice.
  **Exact words** (`ActionSpec.exact`, `rules/exact.ts`): a request that is one of them and nothing else runs the action at once with no model asked, only on the
  person's own final words: early words and a call Omnio makes ahead of them wait (`AWAITS_WORDS`, and the relay owes those words a spoken
  answer), a request it words with none still coming goes to Jev; `isOnly` keeps it from Jev. "Go there" after news (`announced-offer.ts`)
  and `close_now:<ref>` ("close task 4" closes with no question; a running one still asks) use it. A text param's `names: '<param>'` is a short name Haiku writes from
  that param's words (`short-name.ts`; it fails → the words, clipped): a spoken task's title, its words the body. `open_page:<server>`
  opens a dev server's page in a new tab (`open-page.ts`; blocked → a toast with a link; a localhost address only when the page itself is on localhost).
  A stopped Claude (`crashOf`, `api/needs.ts`) shows its reason with Restart and a Needs you row; a tool's add and edit are typed only.
  "Stop listening" said alone (`rules/listening.ts`) pauses the session (`view.isPaused`, `setPaused`, set by the
  relay as the words land): what is said is dropped unshown until "listen", a dictation opened by click excepted.
  The box's mic, or the start word "dictation" said alone or leading ("dictation, run the tests" opens
  with "run the tests"), opens the session's dictation of the same action (`dictate: { start:
  'dictation', send: 'send', cancel: 'cancel' }`); a line the mic turned on (`isForDictation`) only writes
  words down, so nothing heard outside that dictation is sent: while `view.capture` names that pane the textarea is its field
  (`useDictation`: the text, the live words, edits handed over on blur, Send, Escape or Cancel),
  everything said is text, and "send", "cancel", "undo that" said alone or last after a pause are
  its commands.
  **The tab's sessions** (`voiceos/src/os/`, `createOs` in `os.ts`; the wire in `shared/os-protocol.ts`):
  in crew's server and in memory only, so a restart starts the tab afresh (the page opens a new one by
  itself). A request becomes candidates (`rules/candidates.ts`) → Jev picks (`providers/jev.ts`) →
  `rules/decide.ts` runs, asks "did you mean" or refuses → Haiku fills spoken values
  (`providers/haiku.ts`) → a session command, one at a time (`session/`); tools run in the browser
  (`run_tool`/`tool_result`). Soniox's Omnio hears and speaks (`voice/`), and a safe pick runs before the
  sentence is over (`early-turn.ts`). `registry.ts` owns who and how long: a session belongs to the main
  token or one phone and to the origin that made it, `rm phone` ends it, voice goes off 30 s after its tab
  does, 30 min idle forgets it, 20 at most; an Omnio line left open bills, so every way out closes it
  (`Os.stop` on shutdown). News goes to the connected tab looked at last, else to one closed under 5 min ago (held until it is back). A page that connects is told voice's status right after its hello, and ends a line it did not ask for. Providers read their key per
  call; a refused one is said in the tab by name. Logs (`os`, `os-turn`) never carry a key, a session id or
  dictated words. `testdata/os/` holds the recorded cases the rules and whole sessions replay
  (`golden.spec.ts`, `transcripts.spec.ts`); UI tests run the real sessions with scripted providers
  (`test/support/scripted-os.ts`).
  **Crew** (`sessions/setup-session.ts`, `web/os/crew/`, `web/crew/`): the session with ref `setup`,
  cwd home, called **Setup** on the page and in the docs (`CREW_LABEL`; a workstream can be called crew, so "open crew" opens that one first: `findSessions`), one for every machine. The ref, the registry entry and the wire kind are the
  earlier per-machine setup session's, so its history carries on. Only this Mac's runs (`canRun`): a remote's own
  setup session is never started, is stopped on connect without a notice, and the chat API hides it.
  It is first in Sessions and in the sidebar, never active, colored, renamed or closed; `activate` on it
  only restarts a crashed one. It reaches other machines with `crew server machines run <id> -- …` or
  ssh. Its tools are `ask_session`, `request_secret` and `open_task` (a named workstream, no `from`, so
  no report comes back), never `search_files`: that is pre-approved and its folder is the home folder.
  **The guard** (`sessions/crew-guard.ts`, `needsDeveloper`, pure): a PreToolUse hook on its Bash answers
  `ask` for anything destructive, which reaches the developer as a permission card in any mode. Accepted
  risk: it stops accidents and misheard words, not a hostile model (its shell is the developer's), and it
  reads the command's text loosely, so a mere mention can ask too. Below Claude Code
  `MIN_ASK_VERSION` Auto mode could answer a hook's ask, so there it denies.
  A phone can answer that card like any other, so what `/api/crew` refuses a phone (restore, uninstall) is
  kept off the page's buttons there, not out of reach of its sessions.
  Crew's conversation outlives its prompt, so a changed `SETUP_ORIENTATION` is briefed to it once
  (`versionOf`, the registry's `briefing`). Every page session has `CREW_IN_CHAT` set, and crew then prints
  its page's links without the sign-in token.
  **The cards** (`tools/crew-tools.tsx`): workstreams, repos (big cards), workstream, repo and the two add
  forms (beside). They read crew themselves through `/api/crew`, each machine on its own
  (`use-crew-everywhere.ts`), and a pane's data holds refs and names only, so no value reaches voice or a
  log. A workstream value is set there and goes to crew alone. The workstream card is its session, its
  servers, then two closed folds (Environment; Change or remove): a failure lives in the servers card, never
  in a fold. An address is a link only where it opens (`web/opens-here.ts`, the rule voice uses too, and the links in what sessions write). "Ask
  Setup" rows put a sentence in Crew's box (`ask-crew.ts`); only a complete one ("fix it", "set it up", and in
  Crew's own empty card any that does not end in a space, `sentence.ts`) sends. `setup-job.ts` reads what Crew
  sets up from its commands; its checks (`setup-checks.ts`, `SetupChecksCard`) open beside Crew by themselves,
  once, never on a phone or during a dictation, and Crew's head has a **Checks** button only while Crew works on
  it or something in it runs or failed; what they show removed, they close. Restore and uninstall are refused from a phone (`crew/api.ts`).
  **First run** (`web/first-run/`, `memory/first-run.ts`): shown while `GET /api/v1/os` says
  `isOnboarded: false` (nothing saved and crew listed no workstream; a list that has not come is unknown,
  never a first run; never on a phone). `State.firstRun` is `new | underway | done` (`onboarded.json`): a
  listed workstream ends it only while `new`, since underway the first one is its own doing. A row over the
  real page (`SetupRow`) has four steps, read from what crew holds and never from what was said (`steps.ts`,
  pure): Get ready (Claude Code by `GET /api/v1/claude`, the voice keys, optional; drawn without a workspace) →
  `POST /api/v1/first-run`, which starts Crew → the first repo, told to Crew → its dev server, passed by the
  row's own button when it has none → the project's session, opened by the row's **Open** and never by itself,
  then `POST /api/v1/onboarded`. Nothing is put in Crew's box unasked. Meanwhile words said to Crew never mean a
  root action (`isAlone` on its pane result, `spokenRoots`), the row's button is an action of Crew's card with
  exact words, and once the project is ready and Crew rests any that open with "open" and mean it (`steps.ts`, pressed through `setup-next.ts`), Crew stays the big card and the top bar is the wordmark alone (`use-setup.ts`).
  Skip setup lands on Home, whose "Set up your first project" starts it again while there is no workstream.
  Passed without Claude Code, Crew's empty card says what to install (`CrewHello`).
  `/ws` only answers an earlier release's page, so that it reloads itself (`gateway/server.ts`).
  **A removed workstream** ends its session: each machine, after a listing, asks its own crew about every
  session it holds that is not listed (`sessions/removed.ts`, `readGone` in `crew/adapter.ts`), and only crew's own
  "not found" ends one, since a listing can be partial. Its record, permission mode, name, color and place go too, so a workstream made
  again under that ref starts a new conversation in Auto. A renamed one is no removal: crew's line says its new name (`Worktree.Was`),
  so its session ends here and its conversation, tasks', mode, name, color and place go on under that name
  (`manager.endGone`, `workstream_gone`, `state/gone.ts`), over anything still kept there; a remote whose main
  was not listening says it in the next hello's snapshot (`gone`), applied before anything starts. A folder deleted and made again under a running Claude stops it, its conversation kept.
  The page asks the same of a session missing from its list before it closes the card (`use-close-removed.ts`);
  `shared/crew-lines.ts` is the one reading of crew's line, whose wording Go pins.
  **Active sessions and names** are Chat's own preferences, with no crew command. Only an
  active session's Claude runs; an inactive one has no process and is browsed and activated on the page. `shared/active.ts` is the one
  reading of `state.active` outside the reducer and its persistence: `isActive` (never a setup
  session, this Mac's `setup` or a remote's `vm1:setup`), `canRun`
  (what may have a running Claude — an active session or this Mac's setup session, Crew; only the
  lifecycle sites ask it: `startWorker` in `state/helpers.ts` refuses a ref it rejects — every
  implicit start: send, "now", reconnect — and start, stop, resync and delivery go by it),
  `listActiveRefs` (the active set in activation order, setup sessions never in it).
  `state/active.ts` reduces `activate`, `deactivate` (out of the set first, then `stopWorker` —
  the machine-removal clean-up) and `active_loaded` (starts actives present and stopped);
  `machine_resynced` (`state/machines.ts`) runs `matchMachine` on every connect: active+stopped
  starts, inactive+running stops, and the stops are a `machineNotice` ("Stopped N sessions on X
  that aren't active."). Words typed to an inactive session wait in its queue and the
  session is activated; its start sends them. An `activate` for a workstream not listed yet is held
  in `state.pendingActivations` (`PENDING_ACTIVATION_MS`). `state.names` (full ref → name, unique; an empty name
  clears). Persisted in `~/.crew/voiceos/active.json` (`pinned.json` read
  only when it is missing, then migrated) / `names.json`; which session is on screen is each browser's own and never in the state. **Colors**
  (`state.colors`, full ref → `#rrggbb`, `colors.json`; `shared/colors.ts`, `state/colors.ts`) are kept the
  same way, on the server so every device shows them: picked with the **Color** button in a main or plain
  session's card (`ColorButton`: presets, the browser's picker with **Use this color**, none), a click only (said aloud it is refused). It tints the sidebar row, the line
  its tasks hang from and the card's head (`--session-color`, `os-rail.css`), faintly: the dots and state words keep
  their meaning, so no preset is blue, amber, green or red. Deactivating keeps it. `readSessionLabel` (`shared/machines.ts`) is the
  one label rule — a name, else the crew label — and a named session is never prefixed with its
  machine. The always-present **setup** session flag is still `Session.isPinned` (cwd home, crew
  setup only): the name stays because it is on the wire to remotes. Each session has a permission
  mode (`State.modes`, `modes.json`, `state/session-modes.ts`; absent = Auto): Auto, Plan, Ask, Skip
  = Claude Code's `auto`/`plan`/`default`/`bypassPermissions` (`shared/modes.ts`), picked by the
  composer's chip or `/mode` (both a `set_mode` action);
  it rides on `worker_start`, the manager keeps it through the start window, a resync re-sends it,
  an approved plan returns to `beforePlan` (carried on the allow as `setMode`), an allow-once restores
  it, "always" drops `setMode` suggestions, forks never inherit it, and a worker as root refuses Skip
  (`mode_refused`). Setup sessions stay Auto. **Context meter:** the worker reads `getContextUsage({detail:'summary'})` after its init, each
  turn, a finished compaction and a clear, and a resumed session once at its start, before any words
  (its init comes only with them; that reading also names the model for the chip, and an empty one
  is skipped) (`context_usage` → `Session.context`, cleared by
  `conversation_reset`); the composer's `ContextMeter` shows it and sends `/compact` or `/clear`,
  which go through the held-command confirm. **Slash commands:** the worker lists a session's
  commands (`commands_listed` → `Session.commands`); the page's "/" menu (`web/slash-commands.ts`,
  `VOICE_OS_COMMANDS`) adds Chat's own, run on the page and never sent to Claude:
  `/reload-plugins [force]`, `/reload-skills`, `/model`, `/mode`, `/stop`, `/debug <text>` (a
  `save_debug_note` action: the note plus a snapshot of the page into `logs/debug-notes.jsonl`),
  `/update` and `/restart` (the `update` and `server_restart` commands on the main); a `/debug` note
  takes up to `MAX_TEXT_CHARS`, like the box. The `notes/` folder earlier builds saved by voice
  is the developer's: nothing reads, writes or deletes it.
  **Plain sessions** are folder workstreams of the chat project (`workspace/chats.go`:
  `ChatProject`, `AddChat`, `RemoveChat`, `ListChats`): ref `chat/<id>`, `Dir` set, no repos, the
  given name in `Title`. `crew chat add [--dir] [--name]` / `chat rm` / `ls chats` (`cmd_chat.go`)
  keep their 7.x shapes. The server lists each beside the workstreams, `isChat` on the session: no
  crew orientation, no `CREW_REF`, no dev-server reads; the crew name is its given name
  (`readGivenName`). Made and removed through `/api/crew` (`chat_add`/`chat_rm`); a new ref's activation is held until it is listed.
  **Sessions asking sessions** (`sessions/session-ask-tools.ts`, `session-ask-fork.ts`, `fork.ts`,
  `peer-paths.ts`, `secrets.ts`, `state/session-asks.ts`): every session gets an in-process
  MCP server `voiceos` (`ask_session`, `request_secret`, `open_task`, and, Crew excepted, `search_files` —
  `peer-search.ts`, the server's own read-only search, since Claude Code no longer ships Grep/Glob; a
  task's session also `set_status`, `ask_main`, `hand_over`; constant names and descriptions,
  `alwaysLoad`, in `allowedTools`), built fresh per query by `SessionAskBridge.serverFor` and
  carried in `QueryLaunch.peerServer`, so forks declare the same tools and keep the prompt cache
  (their hooks deny every call but `search_files`). An ask, a secret or a new task is reported as
  `session_ask_requested` and its tool call waits (190 s) for `session_ask_answered`; the main's
  reducer decides the name (asker's machine first, else a refusal listing candidates), the limit
  (3 per turn) and the asker's `session_ask` card. An ask (`toMain`: the asker's own main session)
  runs a read-only fork on the target's machine (`session_fork` → `runSessionAskFork`, secret paths
  denied by `decideForkTool`) → `session_fork_settled`; `needs_work` answers "open a task there". The
  asked session keeps a `PeerRun` (`state/peer-runs.ts`) that only the asker's card opens. `open_task` becomes a `crew_task` effect
  (`task add … --from=<asker as that machine names it>`). A secret opens a held `secret` ask; Allow
  → `secret_transfer` to the target's machine, which reads it and sends the bytes beside the state
  into a 0600 temp file under `voiceos/secrets/<ref>/` (gone when the session stops, swept after 24 h);
  only the path reaches the asker. Handed-over files cross machines as `attachment_chunk`s both ways.
- **Tasks on the page** (`shared/tasks.ts`, `state/tasks.ts`, `sessions/task-run.ts`,
  `crew/task-effects.ts`): a task's session is `<ref>#<n>` (`splitRef(...).task`, `baseRef` strips
  it before crew calls and dev reads), a `Session` outside `state.order` and the active set;
  `canRun` takes it while its workstream is known. Tasks ride on the worktrees list
  (`WorktreeInfo.tasks`, from `task ls --all --json`, with `root`/`isRepoless` from `ls workstreams
  --json`) into `state.tasks`, so remotes report theirs unchanged. Every action is a `crew_task`
  effect (a typed `SetupCommand`, run on the workstream's machine) answered by `crew_task_done`.
  The manager claims (`task start --owner=<pid> --json`) before Claude starts, in the workstream
  folder, with `CREW_TASK`, `maxBudgetUsd` = what is left, SDK hooks WorktreeCreate/Remove → `crew
  task worktree …` and a PreToolUse `refuseInTask` (installs, `crew dev`, obvious writes into the main checkout — a `>`/`>>` into it, `cd` into it, `git -C` it with a writing subcommand —, root — `sudo`, `doas`, `su`, `pkexec`, `run0` — and any command containing the text `CREW_TASK` except the plain reads `echo $CREW_TASK`, `echo "$CREW_TASK"`, `echo ${CREW_TASK}`, `printenv CREW_TASK`; lines it cannot model fall back to a strict reading that refuses any shell with a `-c` after it and `env -S`, while the quote-aware reading reads a shell's `-c` string only after the command word or a launcher (`xargs`, `find -exec`, `env`, `nohup`…); names built by expansion or indirection (`${v}_TASK`, `$'…'`) are out of scope; a nudge, not a boundary, like crew's own `CREW_TASK` refusals — `voiceos/src/sessions/task-shell.ts`), and a PreToolUse `refuseEdit` (`task-edits.ts`: Edit, Write, MultiEdit, NotebookEdit refused when the path resolves — realpath, symlinks, `..` — outside the task's folder, its scratch copy or a repo-less workstream's folder; Claude Code's `plans/` stays writable); each turn writes
  `--spent-run`, a stop `task stop`. A task added `--fork-main` (`fork_main` on the record: the New task sheet's "Start with the main session's context (summarised)") whose session has no conversation of its own starts from the main session's registry id with `forkSession` (the main's untouched), its first send `/compact` naming the task and its folder (`buildForkCompact`) as a send of its own ahead of the task's words; no main conversation → a fresh start and `FORK_UNAVAILABLE_NOTICE`. The New task sheet has a workstream picker only when no workstream is given (none is on screen). A closed task owing a report to another machine is delivered by
  the main (`deliverReports`: `task add … --about --about-closed --done` there, then `task set
  --reported`; `reportsInFlight` and crew's `--about-closed` dedupe keep it once). A task on
  screen is written to though it is never active (`planTypedSend`: words start it).
- **The 8.0 migration** (`cmd_upgrade.go`, `workspace/schema.go`): `~/.crew/schema.json`
  holds the version; `MigrationPending` = below 8 with old state present. `decideMigration(pending,
  trigger, up)` (pure) runs it at a launch (crew's server or a remote daemon starting, the old
  process gone), on `crew migrate --yes`, or inline on any command when no server or daemon is
  up (`migrateInline`, `skipsMigration`); with one up, `migrate --yes` refuses and other commands
  stay read-only: `requireMigrated` is the write gate (`ErrMigrationPending`, naming `crew server
  restart` and `crew migrate --yes`). `migrateNow` takes the backup first (of
  `release.NewestBefore(8)`), then `Migrate8`: the pre-2.0 flat layout moved (each moved
  worktree its own repos; only that step needs dev servers stopped, `FlatMovesBlocked`), every
  project file saved in the new shape, `chats.json` made folder workstreams of the chat project
  (`migrateChats`), the schema written last. Idempotent. A pre-2.0 flat file (no `worktrees`)
  keeps flat paths and a bare slug until then.

## Structure

```
crew/
  main.go              dispatch, mustResolve, the add|rm|ls noun trio (old words as aliases)
  cmd_workstream.go    add|rm|ls workstream(s), add|rm repo, oldWordNote
  cmd_worktree.go      the worktree aliases, binding/override/setup/verify/fix cmds, landOn
  cmd_changelog.go     crew changelog … (+ hidden _record, _brief, _due, _write, _import, _paused for the server)
  cmd_task*.go         crew task … (+ _flags, _hook)          cmd_tool.go  crew tool …
  cmd_upgrade.go       the 8.0 migration trigger, crew backup, ls backups
  cmd_restore.go       crew restore, crew _restore          cmd_chat.go   crew chat (folder workstreams)
  cmd_dev.go           crew dev …          cmd_migrate.go    crew migrate
  cmd_run.go           crew env, crew run  cmd_uninstall.go  crew uninstall
  cmd_procs.go         crew ps, crew kill  cmd_doctor.go     crew doctor
  cmd_transfer.go      crew export, crew import (parseImportArgs: --plan | project | workspace | --all)
  cmd_launch.go        crew launch, claude, edit          cmd_trash.go  crew trash
  cmd_housekeeping.go  crew clean          cmd_server*.go  bare crew, crew server (+ the crew voice alias), keys, phones + tailscale
  cmd_scan.go          crew add repo --scan                cmd_binding_preview.go  add binding --dry-run, ls bindings --preview
  cmd_rm_cost.go       rm workstream|repo --dry-run        cmd_update.go  crew update [--check]
  cmd_golden_test.go   the Go-written goldens in voiceos/testdata/ the page reads
  cmd_setup_runner.go  crew _setup — the hidden per-project runner (exempt from help/SKILL)
  internal/
    app/        Bubbletea shell, styles, MoveCursor/RowPrefix/RowName
    atomicfile/ write beside, then rename; a flock
    backup/     crew backup: Keeps, Take, ApplyFiles, manifests
    changelog/  the changelog: records, pure rules, search — never imports workspace
    config/     ~/.crew paths, settings.json
    debug/      debug.log, its tail and parser
    dev/        ports, routes, proxy, binding resolution, conflicts, scan proposals, formatters
    dirsize/    bytes under a directory (pure)
    exec/       git, tmux, editor, ShellQuote, setup steps (mise + lockfile detection)
    help/       structured command tree (help_test pins every command)
    housekeeping/ the sweep: collect → plan (pure) → apply; SweepOnStart, crew clean
    procs/      process inventory and reclaim
    project/    pool CRUD, bindings, setup, NameFromURL, checkouts.go (the --scan walk) — data only
    transfer/   export/import bundle: Collect, Uncovered, Inspect, Clone, Import*, Encode/Decode;
                cli.go (PlanRows, ApplyProject, RenameWarning, CountPhrase)
    transcript/ finds Claude Code's conversations of a folder: their ids, files and times
    trash/      removed checkouts: rename into ~/.crew/trash, detached rm, sweep on start
    uninstall/  crew uninstall
    release/    crew's GitHub release assets: AssetURL, InstallBinary, InstallFile, StashPrevious
    task/       tasks: records, pure rules (rules.go), scratch copies — never imports workspace
    tool/       saved tools (~/.crew/tools.json)
    words/      the one plural rule for printed counts
    voice/      crew's server's lifecycle (tmux session, remembered port, proxy route, login link), its
                install (install.go), requirements (requirements.go), API keys (keys.go), phone
                links (phones.go) and Tailscale serve (tailscale.go)
    workspace/  Ref/Resolved, workstream CRUD, migration (migrate.go, schema.go), base branches,
                smoke start, the launch picker and the worktree (launch) page; check.go (the check
                target, VerdictFor), setup_job.go (the runner), store.go (loadFor/updateFor),
                pool.go (RemoveFromPool, WorkspacesWith, WorkstreamsWith), direct.go
                (directRefusal), wires.go (BindingWires), removal_cost.go (rm --dry-run), chats.go
                (the chat project), tasks.go (what tasks need of a workstream), restore.go
```

Import boundaries that shape the packages: `dev` cannot import `workspace` (it declares its own
inputs — `DevProject`, `ResolveParams` — and `workspace.Resolved` builds them). `project` cannot
import `workspace`; what needs both sides (a binding's preview, a removal's cost) is in
`workspace` or `main`. `workspace` cannot import `voice`: the page URL the worktree page
prints is passed in by `main` (`openWorktreePage`).

### Resolved

`workspace.Resolve(ref)` does the I/O once — one workspace read, one pool read — and returns
every project with its path decided and its pool config attached. Commands go
`mustResolve(arg)` → `*Resolved` → work. Don't call `project.Get` inside loops; that is what
`Resolved` replaced. `res.DevProjects()`, `res.ResolveEnv()`, `res.ResolveParams(ports)`.

### TUI

The terminal keeps one interactive view, for launching; configuration is crew's page.
`crew launch` bare is the **launch picker** (`workspace/view_picker.go`: every worktree from
`ListSummaries`, `[dev]` / `installing…` / `! health`, enter pushes the page). `crew launch
<ref>`, `crew dev tui <ref>` and the `crew <ref>` shortcut open the **worktree page**
(`workspace/view_worktree.go`): launch rows only (Editor + Claude, Claude in terminal, the
remote editor, Shell here — one cursor), its servers read-only (running with URL, or stopped),
the anomaly block `crew dev start` prints, the health block and the runners' table while they
install (launch rows wait, the shell and `l` stay live), `l` for the logs view
(`view_dev_logs.go`, runner logs while installing), and `manageLine` — "manage it in crew:
<page URL without the token> · crew dev start <ref>". It starts, stops, verifies and fixes
nothing. `renderWorktreePage` and `renderPicker` are pure and snapshot-tested. The removed
entry points keep a non-interactive meaning: `crew workspace` / `crew project` print the `ls`
table and "configure in the browser: run crew" (`cmdRemovedTUI`), bare `crew config` is
`config show`, bare `crew export` is everything to the default file, `crew import <file>` is
the plan; creation (`landOn`) prints the runners' table and the page URL, never a TUI.

### New workstream

`AddWorkstream` (and the `AddWorktree` alias path): base-branch table with behind-origin counts (fetches in parallel; `--pull`
(always, from the page's form) fast-forwards local bases without touching a checked-out feature branch — in the
foreground, before the runners) → the workstream recorded, ports reserved → one runner per
repo in the background. Each: git worktree (`git -c core.hooksPath=/dev/null worktree
add`, the error is git's last stderr line, `mise trust` when there is a `mise.toml`) →
`.env` copied from the canonical repo or a sibling worktree → install (`mise trust && mise
install`, then the lockfile-detected package manager (uv.lock, pnpm-lock.yaml, yarn.lock, bun.lock[b], package-lock.json, in that order) or the project's `Setup`; a failure ends
that runner, `crew setup <ref> <project>` re-runs) → smoke of its own servers: which panes
still run and which listen on their port, last log lines for the failed ones, stop. The
command prints the table as it stands and returns (`landOn`); `crew setup status` and crew's
page follow it. The worktree page shows the table every 2 s and holds its launch rows until
the runners are done; `l` opens the runner logs (`NewSetupLogsView`).

## Conventions

- **Every feature is a command.** crew's page composes commands (it runs them and never
  prints them); nothing is page-only (a phone's notifications excepted: only a tap on that phone may turn them on), and nothing needs a tty except the launch view, `claude`
  and `open` (their no-tty error names the data alternative). A read the page uses gets a
  `--json` shape pinned by a golden in `voiceos/testdata/`. A new command goes in `help.go`
  (the launch TUI's entries carry a `Notes` line naming the CLI equivalent), and `help_test` requires its usage line and output format
  verbatim in the crew skill — what an agent reads: `SKILL.md` is the everyday part, kept short (a test caps it) because it is loaded whole, and `references/*.md` hold the command tables, one file read when needed. `docs/commands.md` is
  generated from the same tree (`help.RenderMarkdown`; `TestCommandsDocIsCurrent` fails when it
  is stale — `UPDATE_DOCS=1 go test ./internal/help -run TestCommandsDocIsCurrent`). The guides
  (`docs/guides/`), `docs/concepts.md`, the README and the plugin files (`agents/crew.md`,
  `skills/*/SKILL.md`) follow by hand. A change to Chat's own slash commands
  (`voiceos/src/web/slash-commands.ts`), or to what Chat's voice actions answer to
  (`voiceos/src/web/os/tools/*.tsx`), updates `docs/guides/chat-commands.md` in the same
  change. The guides are `chat.md` (Chat), `setup.md` and `chat-commands.md`; `voice-os.md` and
  `voice-os-commands.md` only point at them.
- **Tab-separated output** for CLI list commands; `--json` everywhere via the global flag
  stripper (`extractFlag` stops at `--` so `crew run … -- child --json` keeps the child's flag).
- **Bubbletea** for the launch view; arrows/enter/esc; letters as accelerators. Every other
  interactive surface is crew's page.
- **Show status after every action.**
- **Warn, never block, at dev-server start.** Crew asserts only facts it owns — ports it
  allocated, projects it placed, URLs it handed out (hence `SmokeUnreached` vs `SmokeIdle`).
  The CLI prints a recorded failure and proceeds; the worktree page shows it and still
  launches. The one carve-out, CLI included: while a setup runner is alive on a worktree, `dev start`,
  `verify`, `setup`, `duplicate` and `rm workspace <p>` refuse (`ErrSetupRunning`) — crew
  owns the fact that it started an install, and a server on top of it is corruption, not a
  warning. `status` and `logs` (and the noun words) are reserved workspace names
  (`ValidateName`). A value pointing at a sibling in the same worktree is normal;
  one pointing into another worktree, or at a sibling's configured port while it runs
  elsewhere, is a conflict.
- **Debug logging** — every external command (tmux, git, editor, package managers, mise)
  goes through `debug.Log(category, …)`: `"tmux"`, `"git"`, `"editor"`, `"dev"`, `"setup"`,
  `"procs"`, `"trash"`, `"uninstall"`, `"voice"`, `"release"`, `"requirements"`, `"chat"`, `"changelog"`. Log the command before running it; log errors inline.
- **Never log binding values** — names, sources and targets only. Values carry URLs and can
  carry credentials.
- **Comments say why, not what.** A comment earns its place with a constraint, a product
  reason, or a non-obvious decision — never a restatement of the next line.

## Tests

`*_test.go` beside the source. `setupTestConfig(t)` points `config.ConfigDir` at a
`t.TempDir()`; nothing touches `~/.crew`. tmux tests use a per-process proxy session name
(`dev.ProxySessionName` set in `setupTestConfig` / `isolateProxy`) so `go test ./...` never
kills a live proxy and packages do not race on the shared tmux server; the proxy pane runs
`/usr/bin/true` via `exec.CrewBinary` (the test binary would re-run the package). Setup
runners: `setupTestConfig` installs `inlineRunners` (each job runs in-process, in order,
before `StartSetup` returns — the old synchronous semantics); `backgroundRunners(t)` runs
them as goroutines for the early-visibility and refusal tests; `realRunners(t)` restores
the tmux spawn with `runnerArgv` pointed at the test binary's helper process (`TestMain`
with `CREW_TEST_CONFIG_DIR`) for the one real-spawn test and the killed-window test.
`recorded(t, ref)` / `stepsOf(t, ref)` read the verdict off disk. Real git via `initRepo` (`workspace_test.go`) and
`remoteAndClone` (`base_test.go`) — worktree creation, migration moves, branch renames and
fetch counts run against actual repositories. Exact full-string comparison is the snapshot
convention (`FormatResolutions`, `RenderPrompt`, `renderWorktreePage`, `ServerCommand`).
tmux-dependent tests `t.Skip` without tmux and tolerate a live user proxy.

```bash
cd crew && go build -o /tmp/crew . && go test ./...
```

Live checks go against a fake HOME (`HOME=/tmp/x crew …`), never the real `~/.crew`, unless
the point is to verify real state.

## Release

GoReleaser on tag push. Always a new tag, never delete and re-tag. `install.sh` is the
distribution method; `crew update` pulls the latest release. Replacing `~/.local/bin/crew`
in place gets SIGKILLed on macOS (signature) — `rm` then `cp`, then `codesign --sign -`.

## Claude Code plugin

`.claude-plugin/` at the repo root ships the `crew` skill, the agent and five guided skills
(`skills/{setup,import,status,where-are-we,open-on-device}` — auto-invoked from their descriptions, or
`/crew:<name>`) for Claude Code: `/plugin marketplace add FurlanLuka/crew`,
then `/plugin install crew@crew`. Keep `skills/crew/` in step with the CLI — it is
what an agent reads to drive crew; bump `plugin.json` with every change to it: an installed plugin only
updates (`claude plugin update crew@crew`; `crew update` does not) when the version moved.

Skills for working on crew itself stay in `.claude/skills/` and are not shipped: `voiceos-evals` and
`debug-notes` (the developer's `/debug` notes, from the log to the fix; a commit that settles one ends
with `Debug-note: <its time>`, which is how the next run knows).
