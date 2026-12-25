# Voice OS

crew's server and its web page. The code, the binary and this folder keep the name Voice OS; on the
page, Voice OS is only the third tab. Home leads to three tabs. **Chat** is the web cockpit that runs a Claude Code
session for each workstream (its main session) and each task through the
[Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk), streams their output to the browser,
and lets you type or dictate to them and answer their permissions and questions. **Set up**
configures crew through its CLI (`POST /api/crew`). **Voice OS** (`/os`) is the voice-first page, a
workspace of cards in its own layout: one session,
task or list in a big card (the group's main pane), the card beside it (its side pane: dev servers,
a server's log, tasks, tools, what needs you, sub-agents), the parked groups as miniatures on the
left. Back brings the newest of them back; ⌘Z and a toast's Undo undo. Every card is a tool
(`src/web/os/tools/`, names in `src/shared/os-tools.ts`): a click and words said take one path, and the browser runs the tool against the chat API (`/api/v1`) and its
event stream, never the State snapshot or the page's WebSocket; its files go up through the page's
own `POST /api/attach`. The words typed in a session's box go straight to the session, never
through the tab's session. Words said that are no request go to the session on screen as the sentence
ends (`src/os/rules/direct.ts`); the box's mic, or "dictation" said alone or leading, opens a dictation
of the session's send action instead ("send" ends it). Its UI tests run the real
sessions with scripted AI providers (`test/support/scripted-os.ts`). crew owns its lifecycle: bare `crew`
starts it and opens the page, `crew server …` manages it. `crew voice …` is the same command,
forever. What one machine runs on another (`crew voice _attach`, `voice logs --local`, `voice
machines`, `voice _restart`, the dev-push handoff) keeps the `voice` spelling on purpose: an older
crew on the other end knows only that one.

The tab's sessions live in `src/os/`, in this process and in memory only: one per browser, over its own
WebSocket (`/ws/os/:id`) on the page's own server, behind the same sign-in and origin checks. Soniox's
Omnio hears and speaks, Jev picks the action, Claude Haiku fills in what was said; the keys never reach
the page. Sessions open their messages with `<spoken>` tags; each finished turn goes through the narrator
in `src/announce/` and, when it has a line, becomes news in the tab that was looked at last: a toast
whose Open brings that session up. The narrator words it with Claude Haiku on the `anthropic` key;
nothing is worded while no tab could get it.

**Using it?** Read [the Chat guide](../docs/guides/chat.md) and [the Voice OS guide](../docs/guides/voice-os.md).
This README is for working on crew's server itself. [CONTRIBUTING.md](../CONTRIBUTING.md) covers the repository-wide rules.

## Run it

```bash
crew          # downloads the server on first run, starts it, opens the page (keys are asked there)
```

The download matches your crew version and `crew update` keeps it current. To run your own
build instead:

```bash
cd voiceos && bun install && bun run install-dev
crew server restart
```

`install-dev` compiles into `~/.crew/bin/voiceos` (or `$CREW_VOICEOS_BIN`) and removes the
`.version` stamp, so the next `crew update` replaces it with the release.

With remotes, a build from source alone can't connect: a remote refuses a main on another version.
`crew server dev push`, from a crew checkout on any machine (the main or a remote), builds that
checkout's crew and Voice OS for every machine's OS and CPU (`scripts/build-dev.ts`), stamps them
`dev-<commit>`, and the main puts them everywhere and restarts every machine, the one you pushed from
last — detached, so it survives the restart. `crew server dev status` follows it.

To run from source with its own state (token, sessions, active set, logs) instead of your real
`~/.crew/voiceos`, point its config folders at a scratch directory and sign in with the token it
writes. The crew CLI it calls still reads your real `~/.crew`, so it shows your real workstreams. Use
a throwaway `HOME` (see [CONTRIBUTING.md](../CONTRIBUTING.md)) to isolate crew too.

```bash
export CREW_CONFIG_DIR=/tmp/voiceos-dev/.crew VOICEOS_KEYS_DIR=/tmp/voiceos-dev/keys
PORT=4100 bun run dev
open "http://localhost:4100/login?token=$(cat /tmp/voiceos-dev/.crew/voiceos/token)"
```

A Voice OS that crew did not launch (`VOICEOS_RECORD_STATE` unset) never writes `state.json`, so
it cannot take over the port and pid crew tracks. It calls whichever `crew` is on PATH, or
`$CREW_BIN`.

## Keys and environment

Keys live in files readable by you alone, never in your shell environment. An exported
`ANTHROPIC_API_KEY` would switch every Claude Code session to per-token billing, so workers have
it (and the other keys) removed from their environment (`sessions/worker.ts`, `buildWorkerEnv`).

| File | For |
| --- | --- |
| `~/.config/crew-voiceos/soniox.key` | dictation (Soniox speech-to-text), and the Voice OS tab's hearing and speech |
| `~/.config/crew-voiceos/jev.key` | the Voice OS tab: Jev picks what a request does |
| `~/.config/crew-voiceos/anthropic.key` | the Voice OS tab: Claude Haiku fills in what was said, answers questions about the screen, and words the news (`src/announce/`) |
| `~/.config/crew-voiceos/discord.key` | optional: the Discord bot that `crew server discord send` posts with (crew's Go code, not Voice OS) |

Only the Soniox key is asked for or reported missing (`config.ts`, `findMissingKeys`; crew's
`KeyNames`; the others are crew's `OptionalKeyNames`, listed as optional; Anthropic's is checked,
Jev's saved as given); the page asks for it (Set up's `keys_set` command, the value on stdin, this Mac only)
and `crew server start` asks at a terminal. Both check the key with its service
(`crew/internal/voice/keys.go`). `crew server keys` lists Soniox's, Jev's and Anthropic's, and `crew server keys set
<soniox|jev|anthropic>` reads one from stdin. A running server
watches the keys folder (`src/key-watcher.ts`), so a new key reaches the next dictation and the
page's missing list without a restart. Voice OS's own lookup (`src/config.ts`, `loadKeys`), in
order:

- **soniox:** `SONIOX_API_KEY`, then `soniox.key`.

With no Soniox key, Voice OS still starts and everything but dictation works.

| Variable | Effect |
| --- | --- |
| `VOICEOS_KEYS_DIR` | Where the key files are (default `~/.config/crew-voiceos`). crew reads the same variable. |
| `CREW_CONFIG_DIR` | Voice OS's view of crew's folder (default `$HOME/.crew`). Its state goes in `voiceos/` under it. The crew CLI does not read this variable. |
| `VOICEOS_CLAUDE_BIN` | The `claude` to run. crew sets it from the `claude` it found, because the tmux server's PATH is not the caller's. |
| `CREW_BIN` | The crew binary Voice OS calls back into (crew sets it). |
| `PORT` | The gateway's port (crew passes the remembered one; `0` picks one). |
| `VOICEOS_PROXY_HOST`, `VOICEOS_PROXY_PORT`, `VOICEOS_PROXY_HTTPS_PORT` | The dev proxy's address, for the allowed WebSocket origins. |
| `VOICEOS_RECORD_STATE=1` | Set by crew only: this instance writes `state.json`. |
| `VOICEOS_DEBUG_AUDIO=1` | Saves every dictation as a WAV (with what was heard) under `~/.crew/voiceos/debug/`. Contributor switch for speech-to-text bugs. `crew server` never sets it, so run from source to use it. |
| `VOICEOS_DEBUG_SPEECH=1` | Lets a page inject dictated words with `window.voiceos.say("…")`, and the Voice OS tab send a request in words with `window.voiceosOs.say("…")`, for demos, screenshots and the UI tests. Refused (absent) otherwise. |
| `VOICEOS_REMOTE_EXEC` | Tests and QA: a shell command run instead of `ssh` for a machine link. |
| `VOICEOS_REMOTE_UPDATE_EXEC` | Tests and QA: a shell command run instead of `ssh … crew update` when a remote is behind. |
| `VOICEOS_LIVE=1` | Enables the live Claude session tests. |

## How it is built

One pure reducer owns the state. Clicks, typed text, worker events and remote reports all become
**inputs**. The reducer returns the next state and the **effects** to run (send to a worker, start
dev servers, run a crew command, and so on). The store stamps every input, and each browser replays
the same stamped inputs, so every tab and device shows the same thing.

```
browser (src/web) ──ws──▶ gateway ──▶ router (typed text) ──▶ store/reducer ──▶ effects
        ▲                    │                                                     │
        └─ dictation_* ◀───── voice-in (Soniox STT)          sessions (Agent SDK: main sessions, tasks)
                                                             remote machines (SSH links), crew CLI
```

### Module map

| Path | What it owns |
| --- | --- |
| `src/app.ts` | The cockpit's wiring: paths, keys, store, sessions, dictation, gateway, persistence, debug notes, shutdown. |
| `src/main.ts` | One binary, two roles: no arguments is the cockpit, `remote serve` / `remote attach` a remote. |
| `src/config.ts` | Paths under `~/.crew/voiceos/`, key lookup, the sign-in token. |
| `src/state/reducer.ts` | The reducer and its effects. The inputs are split by concern into `asks.ts` (permissions, plans, questions, allow-once), `send.ts` and `delivery.ts` (send, queue, aside, promote), `aside.ts`, `machines.ts`, `active.ts` (activate, deactivate, `active_loaded`), `names.ts`, `groups.ts`, `session-modes.ts`, `session-commands.ts`, `commands.ts` (`/clear`, `/compact`), `redirect.ts`, `subagents.ts` (the running sub-agents and their transcripts, `subagentRuns`, capped: every browser replays them), `tasks.ts` (task and tool actions, see below), `session-asks.ts` and `peer-runs.ts` (sessions asking sessions). `store.ts` stamps and fans out; `timers.ts` turns the `expire_peer` and `expire_command` effects into the inputs that come back when they lapse. |
| `src/shared/` | Types and pure helpers shared by server and page: `protocol.ts` (state, inputs, messages), `machine-ref.ts` (`vm1:store-front/main`), `active.ts` (`isActive`, `listActiveRefs`, `listOpenAsks`: the one reading of the active set), `machines.ts` (labels, `parentView`, waiting lists), `tasks.ts` (crew's task and tool shapes, statuses, reports owed), `spoken.ts` / `spoken-tags.ts` (reading and stripping the `<spoken>` tags), `notes.ts` (the notes key rule `crew server notes` shares). |
| `src/router/` | `router.ts` (`routeTyped`): typed text goes to the session on screen, and nowhere else. `state/refs.ts` matches a written name to sessions (`findRefsByName`, used by sessions asking sessions, and `normalizeName` for the developer's own names). |
| `src/sessions/` | One Agent SDK session per workstream's main session and per running task (`worker.ts`), started, resumed and stopped by `manager.ts`, with session ids kept in `registry.ts`. `events.ts` maps SDK messages to observations, `permissions.ts` bridges `canUseTool` to the page, `side-answer.ts` runs asides, `history.ts` rebuilds streams from Claude Code's transcripts at boot, `media.ts` stores images, `doc-links.ts` finds docs, `setup-session.ts` defines the setup session, `task-run.ts` what makes a task's session different (Claude Code's worktree hooks, its guard, the fork's `/compact`), `task-shell.ts` the commands it refuses (`refuseInTask`), `task-edits.ts` the file edits it refuses outside its folder (`refuseEdit`), `session-ask-tools.ts` the `voiceos` MCP server every session gets, and `voice-context.ts` holds the orientation every session gets. |
| `src/speech/` | Dictation only: `voice-in.ts` (a press per tab, its words back to that tab), `stt.ts` (Soniox speech-to-text over a WebSocket), `tokens.ts` (the transcript and the context terms) and `wav.ts` (the debug recordings). |
| `src/announce/` | The narrator, which words a finished turn as the Voice OS tab's news with Claude Haiku: `createAnnouncer({ apiKey })` → `announce(event)`, a `turn_ended` event in and `{ text, priority } \| null` out, called by `src/os/announce-feed.ts`. It imports nothing from the reducer, the store or the sessions. The narrator eval runs against it. |
| `src/memory/` | Files that outlive a restart: `view.ts`, `active.ts`, `names.ts`, `groups.ts`, `modes.ts`, `hands.ts`, `onboarded.ts`, `debug-notes.ts`, `upgrade-notice.ts` (the 8.0 notice, shown once, with its line that voice is gone). Writes go through `json-file.ts` (atomic). |
| `src/dev/` | Dev servers through crew: `servers.ts` and `watch.ts` (crash detection, the fix offer; a crew command that failed becomes a notice on the session). |
| `src/crew/` | `adapter.ts`: Voice OS's own calls into the crew CLI (`ls worktrees` with `ls workstreams` and `task ls --all` for each workstream's folder and tasks, `tool ls`, `ls chats`, `show`, `dev …`, `fix --print`) and `spawnRunner` (stdin, a timeout that kills). `task-effects.ts` runs the reducer's task and tool commands on the workstream's machine. `commands.ts`: Set up's `SetupCommand` union (zod, browser-safe), the pure `toCrewArgv`, per-variant traits (timeout, local-only, detached, json); `test/fixtures/shared/setup-argv.json` is one sample per variant, walked through crew's help tree by a Go test. `api.ts`: `POST /api/crew` (`checkRequest`, validation, status codes) and `createSetupRunner` (here, detached, or over a machine's link). |
| `src/key-watcher.ts` | The Soniox key, read again when its file changes (`watchKeys`). |
| `src/gateway/` | HTTP and WebSocket on 127.0.0.1. `client-messages.ts` is what a page's message does (`createClientMessageHandler`: actions to the store, typed text to `routeTyped`, dictation to `voice-in`), the one handler `app.ts` and both UI harnesses use. `/`, `/voice…`, `/setup…` and `/os…` all serve the one page (its router picks the half). `auth.ts` handles sign-in (a host-only cookie set from `~/.crew/voiceos/token`) and the exact Origin check; `checkRequest` (`crew/api.ts`) is shared by `/ws` and `/api/crew`, which also wants `Content-Type: application/json` and never echoes a body. `validate.ts` checks inbound messages, `client-log.ts` writes the page's `client_log` lines, binary frames are a dictation's audio, and `/media` serves the media folder and nothing else. `phones.ts` and `phone-page.ts` serve the phone links (`/phone/<key>`). |
| `src/api/` | The chat API at `/api/v1` (see below): `schema.ts` (the zod wire shapes a front end imports), `read.ts` (State → domain data), `act.ts` (each request checked, then the page's own Action), `events.ts` (change events off two States), `http.ts` (routes, auth, bodies, refusals), `event-stream.ts` (the SSE streams: gathering, caps, heartbeats). |
| `src/remote/` | Other machines (see below). |
| `src/web/` | The React page, bundled by Bun: `App.tsx`, `components/`, `derive.ts` (pure view logic), `use-connection.ts`. The design reference is `design/crew-web.html`: the prototype of every screen, with its design brief. |
| `src/web/os/` | The Voice OS tab, a workspace of cards. `workspace/` is what they stand on: defining tools and collections, the session's socket and state (`session-connection`, `session-client`), panes that report what they show, and the microphone and speaker (`voice/`). `tools/` are the tab's tools (`session-tools`, `list-tools`, `side-tools`, `manage-tools` with `manage-mutations` (a session's details, a group's, starting one, and a request that names its session; what they show is `manage.ts`, pure), `settings-tools` (the Settings card and its sections, drawn by `settings/`), `task-tools` (a task added by voice, and the Close tasks card that asks before tasks close by number, title, status or age), `task-views` (a task's details and the closed tasks, over `task-story.ts`, pure), `mutations`, `registry` with the roots, `dispatch` mapping the sheets' clicks to pane actions); `OsTab` the layout (`OsWorkspace` keeps one workspace for the page, `OsInstallGuide` stands in first on a phone's link, `PaneView` holds a click until its pane's report has gone, `ConnectionLine`, `OsToasts`, `HistoryRail` for the parked groups); the cards (`SessionCard` with `SessionStreamView` and `OsComposer`, `ListCard`, `ServersCard`, `LogsCard`, `TasksCard`, `ToolsCard`, `NeedsCard`, `AgentsCard` (every running sub-agent, from `agents.ts`, pure), `RunsCard`, `FindCard`, `CloseTasksCard`, `TaskDetailsCard`, `ClosedTasksCard`) follow `client.ts` live and report back (`useLiveReport`). `client.ts` is its one data door: the chat API's reads, actions and `/events`, each read cached by key; `cache.ts` (pure) says which keys an event makes stale. `nav.ts` is the address; `look.ts`, `lists.ts`, `needs.ts`, `task-filters.ts` (pure) the colours (blue needs you, grey handed over, red only a failure), the predicates the actions and buttons share, Needs you and the lists; `adapt.ts` (pure) turns API shapes into the page's stream lines and ask sheets. `tools/ask-actions.ts` turns the ask a session waits on into its pane's actions, one per sheet button, and `tools/dispatch.ts`'s `toOsCall` maps each sheet's click (the page's own `Action`) to that pane action or, for the rest (the box's words, a mode, a model, a file taken back), to an API request, so a click and the words that say it take one path. There is no separate phone version: `../small-screen.ts` (`useIsSmall`) follows the screen's size live, and `SideFrame` keeps one tree at every size. `os.css` draws the frame, `os-pieces.css` its shared pieces and `os-phone.css` (after `os.css`, so its rules win) the small screen: the chip strip above one card, side cards from the bottom, logs full screen. The box's mic is the session's dictation (`composer.ts`, pure, says whether it is this box's and what the box hints); `use-dictating.ts` (`useIsDictatingHere`) keeps a card from opening anything beside it while its box dictates, since the pane beside would take the dictation and drop its words. `turn-log.ts` (pure) folds the session's turn frames, the screen and the tools it ran into one record per turn, and `use-turn-log.ts` posts each to `POST /api/v1/log/turn`: that line is where a wrong pick is read. |
| `src/os/` | The Voice OS tab on the server. `os.ts` puts it together (`createOs`: providers, limits, sessions, news); `registry.ts` holds the sessions (owner, connected tab, 30 minutes idle, voice off 30 s after a tab goes); `socket.ts` and `client-dispatch.ts` take the page's frames (shapes in `src/shared/os-protocol.ts`). `rules/` is pure: what a request can mean (`candidates`), what to do with Jev's answer (`decide`), the screen, history and view. `session/` is one session, a command at a time: running tools in the browser (`browser-link`), clicks, confirmations, undo, dictation, news. `observer.ts` and `turn-decider.ts` take words to a command. `voice/` is the Omnio line: its frames, turns, and acting early on words still being heard. `providers/` are Jev, Haiku and their key refusals. `announce-feed.ts` words a finished turn as news when a tab can get it. |

### Behaviours worth knowing before you change them

- **Typed text goes to the screen.** `routeTyped` sends the words to the session on screen as a
  `send`; with no session on screen they are dropped (and logged). "By the way" (or "btw") to a
  running or blocked session asks aside (`state/delivery.ts`, `decideDelivery`). Words for an
  inactive session wait in its queue and the session is activated; its start sends them. A task is
  never active, yet runs when written to, so its words go straight to it; a task whose workstream is
  gone is dropped, and `activate` refuses a task ref. Typed words never answer what a session waits
  on: while it has an open permission, plan, question, held `/clear` or `/compact`
  (`state/asks.ts`, `isAwaitingButtons`; a blocked call's card has its own Allow and does not
  count), the page keeps the words in the box with "Answer it with the buttons above" and
  `routeTyped` drops any that arrive — except a "by the way", which still goes aside
  (`holdsTypedWords`). A crashed task's Restart is `task_start`, and a task never shows the
  Activate bar. With no session on screen the page says
  "Open a session to send it" (`web/box-hint.ts`).
- **Dictation comes back to its tab.** `ptt_start` opens a Soniox stream for that tab
  (`speech/voice-in.ts`); its live words go to that tab alone as `{ type: 'dictation_words', text }`
  (`null` when they stop showing), never into the state, so two tabs never see each other's words,
  and `ptt_stop` ends it: the final words go to that tab alone as `{ type: 'dictation_kept', text }`,
  verbatim, into its input to send from there. Nothing heard is ever sent to a session. `ptt_cancel`
  throws it away. A press whose release never comes (a key-up lost on blur, a new press from the
  same tab) is ended and its words kept the same way; a tab that goes away drops its dictation.
  Without a Soniox key the tab gets `{ type: 'dictation_error', message: 'Dictation needs a Soniox
  key' }`; the page shows it beside the box and ends the dictation. A gateway `error` (a message it
  refused) is only logged. `ptt_cancel` after Done drops the dictation still finalizing too.
  `simulate_speech` (behind `VOICEOS_DEBUG_SPEECH=1`) brings words back the same way, without a mic.
  Speech-to-text sends Soniox no `language_hints`: it detects the language itself. On the page
  (`web/use-dictation.ts`) the composer's mic, and the phone bar's, starts one: the mic opens for
  that dictation and is let go after it, the live words show after what is typed, Done sends
  `ptt_stop` and Discard `ptt_cancel` (a second click once words were heard), and the kept words are
  appended to the box (`web/dictation.ts`, `appendDictation`) once: `use-connection.ts` keeps them
  in its `DictationFeed` until the box takes them (`takeKept`), so a box mounted later never gets
  them again. Leaving the page mid-dictation sends `ptt_cancel`, and so does moving to another
  screen (`readDictationScreen`): a dictation belongs to the box it started in, Done or not, and its
  words land nowhere else. Without a Soniox key the mic is
  disabled and a notice points at Settings, whose only key is Soniox's.
- **Spoken tags stay.** Every message a session writes for the developer opens with
  `<spoken>…</spoken>` (`<spoken asks>` for a question), as `sessions/voice-context.ts` tells it;
  `BRIEFING_VERSION` hashes that text, so a change briefs every resumed session once. The page shows
  the tag's line as the message's first line, with only the markup gone (`readShownText`, and
  `readShownDraft` while it streams); stored and matched text goes through `stripTags`. A turn whose final message opens with `<spoken asks>` sets
  `Session.needsUser` at `turn_ended`; the developer's next words to it clear it, and a newer
  `<spoken asks>` replaces it. A turn the session started itself, ending with no tag, leaves it as
  it was.
- **Artifacts.** Workers get the SDK's Artifact tools (`CLAUDE_CODE_ARTIFACT=1` in `buildWorkerEnv`; a
  developer's own value stands): docs they make show as cards on the page.
- **Auto mode.** Workers run in the SDK's `auto` permission mode unless the developer picked another
  (`State.modes`). A `permission_denied` becomes a denial on the page. "Allow it" switches that
  worker to `default` mode for one retried call, which Voice OS approves without asking, and then
  back (`state/asks.ts`, `allowDenied`, `restoreModeEffects`).
- **Asides.** While a session works, a question to it is answered aside (`sessions/side-answer.ts`):
  a throwaway fork of its conversation, one turn, every tool denied, like Claude Code's `/btw`. A
  question the fork cannot answer beside the work is queued after it, and one that would change the
  work is held as a redirect for the developer to confirm (`state/redirect.ts`). The page's Send now
  (`promote_queued`, `promote_all_queued`) replaces the running work — unless agents it started
  still run: an interrupt would stop them, so the words are folded into the running turn, read
  between tool rounds. Words with files never go aside. Asides are not saved.
- **Only active sessions run.** An active session's Claude runs; an inactive one has no process
  (`startWorker` in `state/helpers.ts` refuses it, which covers send, promote and reconnect), and its
  dev servers get no fix offer (`dev/watch.ts`). `shared/active.ts` is the one reading of the set
  (`isActive`, `listActiveRefs`) outside the reducer and its persistence. Deactivate goes through
  `stopWorker`, which shares `releaseRefs` with removing a machine. `machine_resynced` matches a
  remote on every connect: active and stopped starts, inactive and running stops. An `activate` for
  a workstream Voice OS has not listed yet (Set up's "Open Voice OS" moments after crew made it;
  `open: true` also shows it) is held in `state.pendingActivations` and answered with a
  `refresh_worktrees` effect (crew's `ls worktrees` read at once); the next list that has it applies
  it, and one older than `PENDING_ACTIVATION_MS` is let go.
- **The setup session is Set up's.** One per machine (ref `setup`, `vm1:setup`), in the home folder
  with the crew CLI: Set up's "Setup with Claude" chat, which sends with the ordinary `send` and
  answers its asks with the `answer_*` inputs. `isActive` is false for every setup ref
  (`isSetupRef`). It still runs: `canRun` (active, or a setup ref) is asked only at the lifecycle
  sites — `startWorker`, `matchMachine`, the resync drain and delivery — so a send to a stopped setup
  starts it and words queue while it works. Names never resolve to it (`findRefsByName`), `activate`
  refuses it, `showView` never opens it, and `active_loaded` drops a stored one. On the wire it is
  still `Session.isPinned` (older remotes read it); `SETUP_ORIENTATION` tells it it is Set up's chat.
- **Tasks are crew's, never Voice OS's.** A task's session is `<ref>#<n>` (`splitRef(...).task`;
  `baseRef` strips it before crew calls and dev reads), a `Session` outside `state.order` and the
  active set, which `canRun` takes while its workstream is known. Tasks ride on crew's `ls worktrees` list
  (`WorktreeInfo.tasks`) into `state.tasks`, so remotes report theirs unchanged, and every action
  from the page is a `TaskAction` (`shared/protocol.ts`) that becomes one `crew_task` effect on the
  workstream's machine, answered by `crew_task_done`; the next listing is the truth, and a refusal
  is a notice on the session. The manager claims the task (`task start --owner=<pid>`) before Claude
  starts, in the workstream's folder, with `CREW_TASK`, `maxBudgetUsd` set to what is left, the
  WorktreeCreate and WorktreeRemove hooks calling `crew task worktree …` and a PreToolUse rule
  (`refuseInTask`, `sessions/task-shell.ts`) keeping installs and `crew dev` with the main session,
  refusing root, obvious writes into the main checkout (a `>`/`>>` into it, `cd` into it, `git -C` it
  with a writing subcommand) and any command with the text `CREW_TASK` in it but the plain reads
  (`echo $CREW_TASK`, `printenv CREW_TASK`) — a nudge: names built by expansion or indirection
  (`${v}_TASK`, `$'…'`) are out of its reach. A second PreToolUse rule (`refuseEdit`,
  `sessions/task-edits.ts`) refuses Edit, Write, MultiEdit and NotebookEdit outside the task's own
  folder, resolved through realpath (Claude Code's plans folder stays writable for Plan mode). A
  task added with `fork_main` (the sheet's "Start with the main session's context", `crew task add
  --fork-main`) whose session has no conversation of its own yet starts from the main session's:
  `resume` its id with `forkSession`, then `/compact` with the task and its folder
  (`buildForkCompact`) as a send of its own ahead of the task's first words; no main conversation, a
  fresh start and a notice. Each turn writes `--spent-run`; a stop is `task stop`. A closed task
  that owes a report to another machine is delivered by the main (`deliverReports`), once. Hand-over
  text goes to the main session's queue as information.
- **Sessions asking sessions** (`sessions/session-ask-tools.ts`, `state/session-asks.ts`): every
  session but setup gets the in-process MCP server `voiceos` with `ask_session`, `request_secret`,
  `open_task` and `search_files`, and a task's session also `set_status`, `ask_main` and
  `hand_over`. Names and descriptions are constant and the server is declared on forks too, so the
  prompt cache holds. An ask, a secret or a new task waits (190 s) for the main's reducer, which
  resolves the name (the asker's machine first), applies the limit (3 per turn) and keeps the
  asker's card. An ask runs a read-only fork on the target's machine (`session-ask-fork.ts`); one
  that would need work answers "open a task there". `open_task` is a `crew_task` effect (`task add
  … --from=<asker>`), so the task waits Not started on that workstream. A secret is the one request
  held for the developer's Allow. The asked session keeps a `PeerRun` (`state/peer-runs.ts`): the
  copy's steps, opened only from the asker's card (**View steps**); Chat's sidebar has no section for
  it, nor for sub-agents, which open from their Agent line.
- **The active set, names and groups are cockpit preferences**, not crew state, and have no CLI
  form. All are keyed by machine ref, dropped at load for machines the state does not know, and
  saved only after the saved list has been merged (`memory/active.ts`, `memory/names.ts`,
  `memory/groups.ts`). `active.json` is read first; `pinned.json` only when it does not exist (setup
  dropped), then written as `active.json`. A corrupt `active.json` is an empty set. A name is unique
  across sessions (`state/names.ts`).
- **Views** are `active` (home) | `session` | `activate {machine?}` | `settings`. A machine removed,
  or a session gone, falls back to Active.
- **Restart keeps the screen.** `memory/view.ts` saves the view whenever it moves and restores it at
  boot; `migrateSavedView` reads an earlier release's (`machines` → Active, `grid{machine}` →
  Activate). For a remote session it waits up to `VIEW_RESTORE_MS` for the machine.
- **A missing folder refuses the start.** Before a worker starts, the manager checks its folder is
  there (`hasFolder`); a gone checkout is a notice and the session's error ("Its checkout is missing
  (<path>). Run crew setup <ref> or verify it in Set up.", a folder workstream "Its folder is
  missing"), never Claude Code's own misleading crash about its native binary.
- **Stop drops the queue.** `interrupt` ends the turn and drops every queued message with it; when
  any were queued the session's stream says so ("Stopped. 2 queued messages were dropped.").
- `/clear` and `/compact` wait for an explicit yes (`src/state/commands.ts`).
- **Slash commands.** The worker lists a session's commands (`supportedCommands()` after init,
  replaced on the SDK's `commands_changed` push) as `commands_listed` into `Session.commands`, not
  persisted; remotes report theirs. The page builds the "/" menu (`web/slash-commands.ts`) and runs
  Voice OS's own commands, which never reach Claude: `reload_session` and `set_model` actions become
  `worker_reload` / `worker_set_model` hands effects (`reloadPlugins({holdOnCacheImpact})`,
  `reloadSkills()`, `setModel()`), answered with a `session_notice`; `/stop` is `interrupt`;
  `/update` and `/restart` are Set up's `update` and `server_restart` on the main.
- **Debug notes.** The page's `save_debug_note {text}` action becomes a `save_debug_note` effect,
  and `app.ts` appends the note with a snapshot of what Voice OS showed (the view, each session's
  status and queue, the open asks, the fix offer) to `logs/debug-notes.jsonl`
  (`memory/debug-notes.ts`). Older notes there also carry `said`, `heardHere` and `spoken`;
  `crew server debug-notes` reads both. The page saves one with `/debug <what went wrong>`, up to
  `MAX_TEXT_CHARS`, the same as the box; a longer one says why and is not called saved.
- **Notes** are read-only: the page has no notes view, nothing in Voice OS reads or writes them,
  and `crew server notes` reads the `notes/` folder earlier builds saved by voice.
- **Attached files.** The page uploads each file to `POST /api/attach?ref=` (`gateway/attach.ts`:
  the raw body, its name in `x-file-name`, cookie and exact origin as `/api/crew`, read in a stream
  that stops at 20 MB with or without a Content-Length). `sessions/attachments.ts` stores it by
  content as `<sha16>/<safe name>` (images also get a `/media` thumbnail), and `attachment_added`
  makes it a chip in `state.attachments` (not persisted, at most 10 a session). The developer's
  words take a session's chips where they enter delivery (`send.ts` `takeWaiting`): into the queued
  message, the fold into a running turn, promote-all and `worker_send.attachments`; a cancel gives
  them back. The manager turns the ids into paths in the message's note, one a line
  (`describeAttached`), so a replay keeps them, and `history.ts` reads that note back as the line's
  files.
- **A session's first message carries what only Voice OS knows**: its dev servers that are down,
  as a note its Claude reads and the page never shows (`state/delivery.ts`, `buildSessionNote`).

### Chat API

`/api/v1` lets a front end other than the page (the Voice OS tab) load what it shows
piece by piece and hear what changed, beside the page's whole-State snapshot on `/ws`, which stays
as it is. It serves domain data only: which session is on screen and the page's notices are not
in it. The shapes are the zod schemas in
`src/api/schema.ts`, browser-safe, so the client parses with the same ones.

Auth is the page's: its cookie, or the same token or a phone key as `Authorization: Bearer`. A
write with the cookie must carry the page's own Origin (as `/api/crew`); a bearer cannot be sent
cross-site without a preflight nothing answers, so it needs none. A removed phone is refused on its
next request, and its event stream ends at the next heartbeat. A front end is better given a phone
key (`crew server phones add`) than the main token: it is revocable on its own. There is no CORS:
the front end runs on the gateway's own origin, or calls from a server. Refs and ask ids go in the
path URL-encoded (`store-front%2Fmain`, `vm1%3Astore-front%2Fmain%231`).

Reads come off the store's State. Actions are checked against it, then dispatched as the Action
the page would send, so the reducer decides what they do and a ref on another machine goes over
its link like a click on the page; nothing here is a second implementation. Each answers `202
{ok: true}` (`POST /sessions` waits for crew and answers `201 {ref}`) or `{error: {code, message}}` with a typed code (`SESSION_NOT_FOUND`, `ASK_NOT_OPEN`,
`ASK_KIND_MISMATCH`, `ASK_WAITING`, `TASK_CLOSED`, `NAME_TAKEN`, `INVALID_BODY`, `INVALID_QUERY`, …;
`API_ERROR_CODES`). Three are `409`s for an action that would change nothing: `NAME_UNCHANGED` (a
rename to the name it already has), `NOT_RUNNING` (an interrupt for a session working on nothing)
and `MODE_FIXED` (a mode for a setup session, which stays in Auto). On a machine out of reach, what the reducer refuses there (an interrupt, a send
now, an answer, an allowed call, a dev action, dev logs; a secret by the machine that holds it) is
`503 UNAVAILABLE`; the rest (taking queued words back, rename, mode, activate) goes through as on
the page. A send follows the page's box: while the session waits on a permission, plan, question or
held command its words are refused (`409 ASK_WAITING`: answer the ask), "by the way" to a working
session is asked aside, and words to an inactive workstream's session activate it.
`202 {ok: true, queued: true}` means the words did not go yet: they wait in the session's queue
until its machine is back or its start sends them.
Activate and deactivate take a workstream's session (main or plain) only, never a task or setup.

| Endpoint | What it is |
| --- | --- |
| `GET /machines`, `/workstreams`, `/sessions` | Every machine; every workstream with its main session's status, open tasks and dev servers; every session (main, task, chat, setup) with status, model, mode, context use, counts of asks and queued words, and the sub-agents running now. |
| `GET /groups` | Chat's tab groups over the active set: `{groups: [{id, name, color, members}], active}`, the groups in the bar's order (where each one's first member sits), each group's members and `active` (every active session, grouped or not) in the developer's order. A group with no member listed now is left out. |
| `GET /sessions/:ref?before=&limit=` | One session: asks, blocked calls (`denials`), queue, attachments, sub-agents, models, the reply still arriving (`draft`), its workstream's tasks (a main or plain session's; a task's session has none), and its stream newest last, one page (`stream.before` is the cursor for the page before). A permission ask carries Claude Code's `suggestions` as it gave them: what "always allow" remembers. |
| `POST /groups` `{name, color?, refs}`; `POST /groups/:id` `{name?, color?}`, `DELETE /groups/:id`; `POST /groups/:id/members` `{ref}`, `DELETE /groups/:id/members/:ref` | Make a group from two active sessions, rename it, ungroup it, put a session in or take it out (`GROUP_NOT_FOUND`; `NOT_ACTIVE`: only active sessions are grouped). A group left with one member ends. |
| `POST /sessions` `{machine, dir?, name?}` | Start a plain session (`crew chat add`) on a machine and activate it once that machine lists it: `201 {ref}`, `NAME_TAKEN` (one still being made counts), `CREW_FAILED` with crew's line, `503` for a machine out of reach. |
| `POST /sessions/:ref/reload` `{kind, force?}`; `POST /debug-notes` `{text, ref?}` | What `/reload-plugins`, `/reload-skills` and `/debug` do. |
| `GET /sessions/:ref/runs` | What ran beside it, newest last: its sub-agents' transcripts (`isRunning` while one runs, `toolUseId` its Agent call's line) and other sessions' asks of it (`peers`: the read-only copy's steps and answer). |
| `POST /sessions/:ref/send` `{text}`, `/interrupt`, `/model` `{model}`, `/mode` `{mode}`, `/name` `{name}`, `/activate`, `/deactivate` | The page's actions on a session. |
| `POST /sessions/:ref/queue/:id/send-now`, `DELETE /sessions/:ref/queue/:id` | Send queued words now, or take them back. |
| `DELETE /sessions/:ref/attachments/:id` | Take back a file waiting for the next words (`ATTACHMENT_NOT_FOUND` once it went). Files are added through the page's `POST /api/attach?ref=`. |
| `GET /asks`; `POST /asks/:id/answer` `{kind, …}` | Every open ask; an answer names the ask by id and its kind (`permission` `{decision}`, `question` `{answers}` or `{decline}`, `plan` `{isApproved}`, `command`, `redirect`, `secret`). One already answered — from another device — is `409 ASK_NOT_OPEN`, never carried to the next ask. |
| `GET /denials`; `POST /denials/:id/allow`, `/dismiss` | Every blocked call still waiting; allow one once, or leave it blocked (the card goes on every device). |
| `GET /tasks?status=&workstream=`, `GET /tasks/:ref`; `POST /tasks` `{workstream, title, body?, forkMain?}`; `POST /tasks/:ref/start` \| `stop` \| `hand` \| `close` \| `reopen` | Tasks (`reopen` of an open one is `409 TASK_OPEN`); `status` takes crew's statuses, `open` and `closed`, comma-separated. |
| `GET /tools`; `POST /tools` `{name, prompt}`; `POST /tools/:id` `{name, prompt}`, `DELETE /tools/:id`; `POST /tools/:id/run` `{workstream, where?}` | Saved tools: add, edit (`NAME_TAKEN` in any case), delete, run. `where` is `task` (the default: a new task) or `main` (the prompt goes to the main session as a message, queued behind an open ask; an inactive session is activated). |
| `GET /status`; `POST /status/notice/dismiss` `{notice}` | What concerns every session: this Mac's Claude usage in percent and the machine notice. A dismissal names the notice by its words, so one that came since stays (`409 NOTICE_CHANGED`). |
| `GET /workstreams/:ref/servers`; `.../servers/:name/logs?lines=`; `POST .../servers/start` \| `stop` \| `restart`; `POST .../servers/:name/fix` | Dev servers: status, `crew dev logs` on the workstream's machine, the lifecycle, and crew's fix prompt to the workstream's session for a server that died or is not listening. Ports and bindings stay in Set up. |
| `GET /os`; `POST /os/sessions`; `GET /os/sessions/:id` | The Voice OS tab's session: which voice keys are not set (`{missing}`, names only, never cached; `shared/voice-keys.ts` says what each allows: Soniox alone dictates, all three talk) and `isPhone` for a phone's key; a new session, made whichever keys there are (`201 {sessionId}`, `429 RATE_LIMITED`, `503 UNAVAILABLE` when too many are open); whether one is still there and yours (`404 SESSION_NOT_FOUND`). Its socket is `/ws/os/:id`, from the origin that made the session. |
| `POST /log/turn` `{heard \| heardLength, via, outcome, pick, confidence, pane, dictating}` | One voice turn of the Voice OS tab (`src/web/os/turn-log.ts` decides what a turn is), logged under `os-turn`: `crew server logs --cat=os-turn` shows each spoken turn with what was picked, its confidence and what ran. A turn that touched a dictation carries only the length of its words, and the route drops `heard` from any turn marked `dictating`. |
| `GET /events` | Server-sent events, each a `data:` line of one `ApiEvent`: `hello {seq}` first, then `session_added`/`removed`/`changed {ref}`, `session_streamed {ref}` (only the conversation moved — a reply streaming in or a line added — so a client refetches the stream, not the rest; a `session_changed` for the same ref in the same batch stands for both), `ask_opened`/`ask_answered {askId, ref}`, `denial_opened`/`closed {denialId, ref}`, `task_changed {ref, workstream}`, `server_changed {workstream}`, `tool_changed {id}`, `machine_changed {id}`, `status_changed` (usage or the notice: refetch `/status`), `groups_changed` (a group or its members changed, or the active order moved: refetch `/groups`). Read off two States, gathered per 100 ms and sent once each, only events after the stream's own `hello`; a client refetches what they name. `hello` (also after a reconnect) means refetch everything: there are no resume ids. At most 32 streams, 8 per phone or for the main token (`503` beyond); one that stops reading is ended, and a removed phone's at the next phones sweep (2 s). |

Logs (`api`) carry the method, route pattern, status, time and phone id (refusals too), never a
body.

Clients should `safeParse` each event and each stream item on its own and skip one whose kind they
do not know: new kinds are added without a version bump.

### Remote machines

`src/remote/`: a remote runs the same binary as `voiceos remote serve`, a daemon that crew keeps in
tmux (`crew server remote`). It runs only the session manager (`host.ts`), behind a 0600 unix
socket. `voiceos remote attach` bridges an SSH login to it, and `crew voice _attach` execs it
(`ssh.ts` builds the SSH command, with `BatchMode=yes`). The main keeps the one reducer:

- Refs carry the machine (`vm1:store-front/main`, `src/shared/machine-ref.ts`).
- `mapping.ts` routes effects out and prefixes reports in.
- A reconnect is a snapshot the main reconciles (`resync.ts`), never an event replay. Effects not yet acknowledged ride in the next hello and are applied once.
- `link-state.ts` turns an SSH exit into the reason the machine card shows.
- An attached file reaches a remote ahead of the words that carry it: `link.ts` sends it as
  `attachment_chunk` effects of 256 KB through the same outbox (in order, resent on a reconnect),
  once per file per run, and the host's manager puts it together under `remote/attachments/`
  (`writeChunk`, a file already there kept as it is).
- A remote on another release refuses the main. When the remote is behind, the main runs `crew update`
  there over SSH (`ssh.ts` `updateRemoteCrew`, `versions.ts` `decideVersionFix`), once per remote
  version per run, and reconnects; the daemon switches release on that connect, at once. A newer
  remote is never downgraded, and a `dev` build on either side updates nothing.
- Either side may run the other's crew with a `call` / `result` pair (`protocol.ts`). Calls are
  never effects: not queued in the outbox, not replayed after a reconnect. `pending-calls.ts` keeps
  the ids and timers on both ends, and rejects what is in flight when the link goes.
  - Main → remote: `dev …` and `fix --print` for the dev watch (`host.ts` `isAllowedCrewCall`),
    and Set up's typed commands: the call carries `command` (and the variant's timeout), the remote
    validates it with the same schema and builds the argv itself (`planCrewCall`; local-only
    variants refused). A remote too old to know `command` strips it and refuses the args with `not
    allowed`, which the main turns into `remote_outdated` with that remote's version.
  - Remote → main: `crew server logs|debug-notes|notes` run on a remote asks the daemon's second
    0600 socket, `query.sock` (`query-socket.ts`: one `{"args":[…]}` line in, one answer line out,
    shapes in `test/fixtures/shared/query-socket.json`, shared with crew's Go client). The host
    forwards it to the attached main, answering `no-main` at once when none is attached or the link
    drops, `timeout` after 30 s. The main admits only those read-only commands (`link.ts`
    `isAllowedQuery`, never `--local`), runs its own crew one query at a time with a 25 s deadline,
    and relays `{code, stdout, stderr}` as they are; output over 2 MB comes back as an error.

The machine list is `~/.crew/voiceos/machines.json`. It is written only by `crew server machines`
(the page goes through it) and watched while running (`cockpit-machines.ts`). What a change could
not do (a host already connected or one ssh cannot reach, words dropped with a removed machine, or
crew's reason when the file was not saved: `machine_notice`), and the sessions a reconnect stopped
because they are not active ("Stopped 2 sessions on Build box that aren't active.", `matchMachine`),
is `State.machineNotice`, shown on every screen until `dismiss_machine_notice`.

### State on disk

Everything is under `~/.crew/voiceos/` (`src/config.ts`, `resolvePaths`):

| Path | What |
| --- | --- |
| `token` | The sign-in token (0600, tightened if looser). |
| `state.json` | Port, pid, start time and machine statuses, for crew (`VOICEOS_RECORD_STATE` only). |
| `sessions.json` | The registry: each ref's Claude Code session id and briefing version. An id is dropped only when Claude says that conversation is gone (`isMissingConversation`); a kill or crash while it reopens keeps it, so the next start resumes the same history. |
| `view.json` | The last view shown — saved whenever the view moves (a switch, or an activation that opens its session). |
| `active.json` | Active refs, in activation order. `pinned.json` is read once, only when this file does not exist. |
| `names.json` | Session names by ref. |
| `groups.json` | The top bar's groups (`{groups, openGroup}`, the 7.x format unchanged), merged after `active.json` (`memory/groups.ts`): groups made since boot win, members no longer active are dropped, and each group stays one block in the active order (`state/groups.ts` `reconcileGroups`). |
| `modes.json` | Each session's permission mode (absent is Auto). |
| `hands.json` | Each task's hand-over already given to its main session, so a restart never gives it twice (`memory/hands.ts`). |
| `onboarded.json` | Set up's first run went by on this Mac (finished, skipped, or crew already had workstreams): Home never opens it again, even with nothing set up. |
| `upgrade-8.json` | The 8.0 notice was made (`memory/upgrade-notice.ts`): written on the first 8.0 start whether or not there was anything to say. Groups carry over, so it says nothing of them; a saved notice from an earlier 8.0 build loses its "groups are gone" line when it is read. |
| `notes/<project>.md`, `notes/_general.md` | The developer's notes, one line each (`crew server notes`). |
| `media/` | Images by content hash, swept after 30 days. |
| `attachments/` | Files the developer attached, `<sha16>/<name>`, swept after 30 days. |
| `machines.json` | Other machines (crew writes it). |
| `logs/voiceos.log` | The log (`crew server logs`). Rotated at 20 MB into `voiceos.log.1` … `.5`, newest first (`log.ts`); `ts` stays the first key of each line, since crew compares it before decoding. |
| `logs/debug-notes.jsonl` | Debug notes, each with a state snapshot (`memory/debug-notes.ts`, `crew server debug-notes`). Never rotated. |
| `debug/` | Dictation WAVs, only with `VOICEOS_DEBUG_AUDIO=1`. |
| `remote/` | A remote daemon's own registry, media, attachments, sockets (`remote.sock` for the link, `query.sock` for crew's queries), `daemon.json` and log (rotated the same way). |

## Develop and test

```bash
bun install
bun run check                      # biome + eslint
bun run typecheck                  # native TypeScript (tsgo)
bunx tsc --noEmit                  # classic tsc
bun test src evals                 # unit specs, no network (bun run test)
bun test test/ui                   # browser tests (Playwright Chromium)
```

The live tests cost money, never run in CI, and run only when asked with `VOICEOS_LIVE=1`
(`bun run test:live` runs them all):

```bash
VOICEOS_LIVE=1 bun test test/live/session.test.ts   # real Claude sessions on Haiku
VOICEOS_LIVE=1 bun test test/live/audio.test.ts     # Soniox fixtures → STT; bills Soniox
```

Without `VOICEOS_LIVE=1` they skip, so a bare `bun test` costs nothing. The Soniox one also needs a
Soniox key (`~/.config/crew-voiceos/soniox.key` or `SONIOX_API_KEY`); each run costs a fraction of a
cent.

## Evals

The one suite left is the narrator's (`src/announce/`), tested against the real model. Every
run bills your Anthropic key, so work with `--only` and run the full suite once before review:

```bash
bun evals/run.ts narrator --only=<id>,<id>     # just the cases your change touches: no scores, no baseline
bun evals/run.ts all                           # the narrator (Haiku, judged by Sonnet); fails below floors or baseline
bun evals/run.ts all --update-baseline         # after an intended change, full run only
```

`--narrator-model=` tries another model without touching the baseline. Cases live in
`evals/narrator/cases.json`. The speech-to-text fixtures the live audio test reads come from
`scripts/gen-audio-fixtures.ts`:

```bash
bun scripts/gen-audio-fixtures.ts <id>…   # regenerate after editing evals/audio/cases.json (bills Soniox TTS)
```

Eval cases use crew's generic example names (store-front, store-api, checkout-api, signals, admin,
infra-ops) and are patterned on real sessions, never copied from them.

## Release

`scripts/build-release.ts <version>` builds `voiceos_<version>_<os>_<arch>.tar.gz` for
darwin and linux, arm64 and amd64. GoReleaser attaches the archives to the crew release
(`release.extra_files`), and crew downloads the one that matches its own version. The Linux builds
target glibc. All four are built on one runner with `bun build --compile --target=…`; no dependency
is native, so nothing needs installing per platform.
