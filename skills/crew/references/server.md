# Launching, and crew's server

Opening Claude or an editor on a workstream; the server behind Chat: lifecycle, keys, machines, phones, Tailscale, Discord, dev push, logs and debug notes.

```
crew claude <project>[/<workstream>]                     Claude Code in this terminal, in the worktree
crew edit <project>[/<workstream>] [--editor=cursor|code]   local editor on the worktree, prompt + Claude wired
crew open <project>[/<workstream>]                       a shell in the worktree directory
crew code <project>[/<workstream>]                       remote-SSH URL for Cursor/VS Code (needs ssh_host)
crew start <project>[/<workstream>]                      print the orientation prompt
crew launch [<project>[/<workstream>]]                   TUI: with a ref, the launch page; bare, a worktree picker
```

- `claude` and `open` replace the crew process and refuse without a terminal — the user runs
  them, not you (bare `fix` prints instead). `claude` skips permissions, passes every project
  with `--add-dir`, sets `CREW_REF`, and injects the orientation prompt (`crew start` prints
  it): the projects, their paths, and a `## crew` section telling that session to drive the
  servers through crew.
- `edit` opens Cursor (else VS Code) locally; `code` prints a URL for another machine. Both
  say which they are in `crew help`.
- The launch page (`crew launch <ref>`, `crew <ref>`) launches only: Editor + Claude, Claude
  in terminal, the remote editor, a shell; its servers show read-only with `l` for logs, and
  its last line names where to manage the worktree — crew's page (its link without the
  sign-in token) and `crew dev start <ref>`.

### crew's server and its page

`crew` (bare) starts crew's server when it is not running and opens its page in the browser
(Chat); with no terminal, over SSH or with `--no-open` it
prints the link (over SSH: the proxy's link whenever crew's proxy reaches the server — a
`domain` set or the automatic `<server_ip>.nip.io` — else the
`ssh -L <port>:localhost:<port> <host>` line to run on the user's computer). It needs tmux
alone and never asks for keys (the page does). On a machine running `crew server remote` it
says so and exits 0 — the main's page is where that machine is set up. `crew server`
(bare: `status`) is the lifecycle: `start` (checks tmux and Claude Code, downloads crew's server on
the first run, asks at a terminal for a missing key), `stop`, `restart`, `status`, `keys`.
`crew voice …` is the same command under its old name and works for good (bare `crew voice`
still starts it); at a terminal it notes the new name. Chat holds one Claude Code session per
workstream and task, streams their output, and takes messages, permission answers and questions by
clicking, typing or speaking; **Setup** there is one more, always on, in the home folder, for setup
on every machine. Workstreams, repos, machines and crew's settings are cards there. A secret for one
workstream (`crew add override`) is best set by the user on that page (Settings, Workstreams, the
workstream, Environment), where no session sees it.

It runs in tmux session `crew-server` (outside `crew-dev-*`, so `crew dev stop` and `crew
kill` never stop it; one started before the rename, `crew-dev-os`, is still recognised and
stopped) on a remembered port, and registers the proxy route `voice--os.<domain>`. Browsers
only grant the microphone on localhost or HTTPS: the localhost link works on this Mac, and the
proxy link is HTTPS whenever the proxy serves it, so it works on any device that trusts
crew's CA (`crew dev proxy trust`). `crew server start` again reprints the link (sign-in is a
cookie; inside a Chat session it is printed without its sign-in token); `crew server stop` ends it and its sessions, which resume on the next start. `os` is
a reserved workspace name.

`crew server start` (unless it already answers) first checks what the server needs — tmux, and Claude Code
(`claude` on PATH or `VOICEOS_CLAUDE_BIN`, handed to the server as found) — and stops with the fix for
anything missing (`--json`: `{"missing":[{name, why, install}]}`, exit 1). The first start downloads crew's
server (25–40 MB) from the release matching this crew; `crew update` refreshes it once it is installed (a
version stamp beside the binary says which release it is) and never restarts a running one
(`crew server restart` picks the new version up). A dev build of crew has no release to take it from:
`cd voiceos && bun install && bun run install-dev`. Chat needs no API key to click and type in. Its keys are
for voice, stored in `~/.config/crew-voiceos` (owner-only, never exported to a shell — an exported
`ANTHROPIC_API_KEY` would bill every Claude Code session per token). Set them in Settings → Voice, or:
`crew server keys` lists them (`<name>\t<set (file|env)|missing>\t<path>`, never a value) and
`crew server keys set <soniox|jev|anthropic>` reads one from stdin. Dictation needs `soniox`, and talking to
Chat needs all three: `soniox` hears and speaks, `jev` picks what the words do, `anthropic` fills in names
and answers and words the news (Claude Haiku). `jev` and `anthropic` are listed (`--json` marks them
`optional`), never asked for or reported missing. Keys stay on the server, never on the page. Soniox's and
Anthropic's are checked with their service, Jev's is saved as given. A rejected key is not saved
(`Soniox rejected that key — check it and try again.`), one that could not be checked (offline) is. A
running server picks a new key up on its next use.

**Other machines.** One crew server (the main) can drive the sessions of another machine's worktrees — a VM,
a second computer — over SSH. On that machine (the remote), install crew and run `crew server remote` once:
it checks tmux and Claude Code, installs crew's server and starts a daemon in tmux that outlives any SSH
link (`crew server remote status|stop`). On the main, `crew server machines add <ssh host> [--name=<name>]`
(or Settings, Machines on the page) records it in `~/.crew/voiceos/machines.json`, and a running server connects
within a second with `ssh <host> … crew voice _attach` (the alias — an older remote knows only that name) —
BatchMode, so the host must be reachable with your keys and its host key trusted (run `ssh <host>` once).
How the machine is reachable is its own business: LAN, a VPN, an SSH config alias. Its sessions show under
their machine (`vm1:store-front/main`, shown with the machine's name), its dev servers are its own crew's,
and a dropped link never stops them: the main reconnects, catches up from a snapshot and says one recap
line. `crew server machines` lists `<id>\t<name>\t<host>\t<status>` (status as the running server last saw
it, `stopped` when it is not running). `crew server machines run <id> -- <crew command>` runs one crew
command there (`crew server machines run vm1 -- dev status store-front/main`): input, output and exit code
pass through, 255 means the SSH connection failed (one lost midway may have left the command done: check
before repeating it); in a `while read` loop add `</dev/null`. A machine is a main or a remote, never both.

**Plain sessions: `crew chat`.** crew's server can run plain Claude sessions beside the worktrees — a
conversation in a folder of the user's choosing, with no workspace, worktree or crew orientation.
`crew chat add [--dir=<path>] [--name=<name>]` records one on this machine (`~/.crew/chats.json`; the folder
must exist, home when none is given, `~` is home; nothing is created) and prints
`added\tchat/<id>\t<folder>`; `crew ls chats` lists them (`chat/<id>\t<name>\t<folder>`, `--json`
`[{id, dir, name, created}]`); `crew chat rm <id>` drops the record and never touches the folder. crew's
server lists each as `chat/<id>` (`vm1:chat/<id>` on a remote) beside the worktrees; the user usually makes
them from crew's server (Start a session). `chat` is a reserved workspace name.

**Discord.** Optional: a bot of the user's own on their Discord server, which `crew server discord
send` posts text and files through (next section); there is no voice in Discord. The user makes the bot
(Discord Developer Portal → app → Bot → copy the token) and invites it with View Channel, Send
Messages and Attach Files; then `crew server discord setup` reads the token from stdin (hidden at a
terminal — hand the user `pbpaste | crew server discord setup`, never put the token in a command
line or your reply). A rejected token is not saved; an accepted one goes to
`~/.config/crew-voiceos/discord.key` (owner-only). It then decides the server (the only one the bot
is in, else `--guild=<id>`) and the channel messages go to: `--text-channel=<name|id>`, else the
one an earlier setup on that server picked, else a text channel named `voice-os` or `crew`, else
the first text channel as Discord lists them; a server with only voice channels gets a voice
channel's own chat. It checks the bot's View Channel, Send Messages and Attach Files and writes
`~/.crew/voiceos/discord.json` (`{guild,channel?,channel_name?,guild_name,text_channel?,text_channel_name?}`;
`channel` is a voice channel, recorded when there is one, whose chat `--text-channel=voice` means).
It prints `server: Private (155…)`, `messages: #crew (1001…)`, `ready: …`; a server with nowhere
to post, or a `--guild`/`--text-channel` it cannot find, lists `<id>\t<name>` and exits 1, and a
rerun with nothing pasted reuses the saved token. `--user` from earlier builds is accepted and
ignored with one note. With no token at all it prints the four setup steps. `crew server discord
status` prints `<field>\t<value>` rows — setup, token, server, messages, and the voice channel when
one is recorded; `--json`: `{set_up, token, config|null}`. `crew server discord off` removes
discord.json and the token (`removed\t<path>` per file).

**Posting to the user's Discord: `crew server discord send`.** Only when the user asks you to send
something there ("send that screenshot to Discord") — never on your own. `--text=<message>` (or text
piped on stdin) and any number of `--file=<path>` (at most 10, each at most 10 MB; text over 2000
characters goes as `message.md`); every limit is checked first, so it posts whole or not at all,
and mentions never ping. It prints `sent to <where>: <link>`; `--json`: `{channel, channel_name,
message, link, files, text_attached, is_voice_chat}`. It works the same on the main and on a remote:
a remote stages the message under `~/.crew/discord-out/<id>/` and the main fetches it over scp and
posts it with its token (the token never leaves the main). Messages go to the channel setup
picked; `crew server discord setup --text-channel=<name|id>` moves them (the bot needs View
Channel, Send Messages and Attach Files; `voice` is the voice channel's own chat; a rerun without
the flag keeps it). `crew server discord channels` lists where a message can go
(`<id>\t<name>\t<text|voice>`, marking the voice channel and the current one). A session is told
about `send` in its orientation only when Discord is set up (on a remote, when the main says so).

**Phones.** A phone or tablet opens Chat by a link of its own. `crew server phones add [--name=<name>]`
prints the link once (`<base>/phone/<key>`; only the key's sha256 is kept in
`~/.crew/voiceos/phones.json`, so a lost link means rm and add again), then a line saying how it
reaches crew; `--json`: `{id, name, link, address, via}` with `via` `tailscale` (crew on
the tailnet, HTTPS from anywhere), `proxy` (the dev proxy, same network) or `local` (localhost,
this machine only). The name defaults to `Phone`, then `Phone 2`…. `crew server phones` lists
`<id>\t<name>\t<created>\t<device|->\t<last_seen|->` (device and last seen as crew's server wrote them to
`phones-seen.json`; `--json` `[{id, name, created, device?, last_seen?}]`); `crew server phones rm
<id>` stops that link at once. Hand the user the link — it is a sign-in; never paste it anywhere else.
Notifications for when a session needs the user are turned on in the app on the phone itself (Settings →
Phone and tablet), over Tailscale or the trusted proxy; on an iPhone the app must be on the home screen. No
command turns them on; `crew server logs --cat=push` says what became of each.

**Tailscale.** `crew server tailscale` checks installed, running, signed in, HTTPS certificates
on for the tailnet, and whether crew serves its page there, as `<check>\t<value>` rows with a
`detail` row naming what is in the way (`--json`: `{installed, running, signed_in, user, host,
https, serving, url, detail}`). `crew server tailscale serve` refuses until all of those hold, then
runs `tailscale serve --bg --https=443 http://127.0.0.1:<crew's server port>`, records
`~/.crew/voiceos/tailscale.json` (`{host, url}`) and prints the url; phone links made after it use
it. `crew server tailscale off` stops it and removes the record (`removed\t<path>`).

**Trying a branch on every machine: `crew server dev push`.** A remote refuses a main on another version, so
a branch built from source can't meet your remotes until it is released. `crew server dev push`, run in a
crew checkout on any machine — the main or a remote — builds that checkout's crew and crew's server for each
OS and CPU your machines run (go and bun needed there), stamps them `dev-<commit>` (`-dirty-<hash>` with
uncommitted ones, so each new change is a new version), and hands the push to the main, where it runs
detached in tmux `crew-voice-push`: restarting crew's server, or the Claude session that asked, never ends
it. It copies both binaries everywhere and checks them (any failed copy → nothing installed), then installs
and restarts each machine — the other remotes, the main, the machine you pushed from last. A machine out of
reach is skipped and named. It returns at once; `crew server dev status` (from any machine) follows it:
`<version> from <source>: <phase>`, then `<machine>\t<goos>_<goarch>\t<state>`. `--dry-run` lists the
machines and targets only. `crew update` on a machine goes back to the release. The first push must start
from the main: a remote's push needs a main that already runs dev push.

**Debugging the server and Chat: logs, debug notes, notes.** Read these through crew, never by grepping
the files (the log rotates at 20 MB into `voiceos.log.1` … `.5`, and a remote's log is on
another machine):

- `crew server logs` — the log from every machine at once, merged by time, newest `--lines` (80) printed
  oldest first. Filters: `--since`/`--until` (a span back `10m`/`2h`/`3d`, a clock time `10:02` — one still
  ahead means yesterday — or an ISO time; converted to UTC where you typed it), `--cat=gateway,worker`,
  `--level=warn` (and above), `--grep` (the message and field values, any case), `--machine=`/`--exclude=`
  (an id, a name, or `main`). On the main it asks each remote over SSH in parallel (20 s each;
  `! asking 2 machines…` on stderr): a machine that does not answer is a `! vm2 (build box) unreachable: …`
  line on stderr and a row in `unreachable`, the others still print;
  `! vm1 runs an older crew; run crew update there` when its crew predates this. Exit 1 only when no machine
  answered. `--machine=main` is the fast look, no SSH. On a remote it asks the main through the daemon's
  link and prints what the main would; with the main not connected it prints its own log after
  `! the main is not connected; showing only this machine's logs`
  (`! restart the remote daemon with crew server remote` for a daemon from before this). `--json`:
  `{"lines":[{ts,machine,level,cat,msg,fields}],"unreachable":[{machine,name,reason}]}`.
- `crew server debug-notes` — what the developer flagged, typed in Chat as `/debug <text>` (`n` is the
  note's line in `debug-notes.jsonl` and survives filters); `debug-notes show <n>` prints the whole note
  (sessions, asks; what was said and heard on notes from earlier builds) and then the main's log within
  `at ± --around` (30s), saying so when that stretch has rotated out. `--json`:
  `{"notes":[{n,at,view,text}]}` / `{"note":{…},"lines":[…]}`.
- `crew server notes [<workspace>|--all]` — the notes the developer said to earlier builds (bare: the
  general ones; a workspace any way the server named it); nothing adds to them now. `--json`:
  `{"notes":[{workspace,at,text}]}`.

Notes and debug notes live on the main; on a remote they come through the link and fail with the
reason (exit 1) when the main is not connected. Unknown flags are an error. Start from a debug
note: `crew server debug-notes`, then `show <n>`, then widen with `crew server logs --since=… --until=…`.
