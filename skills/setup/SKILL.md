---
name: setup
description: >
  Guided crew workstream setup — which repos (paths on disk, git URLs, or picked from `gh repo
  list`), which dev servers and bindings, then proves each repo runs from a
  fresh checkout, builds the workstream and checks the servers come up. Use when the user
  wants to set up, create or bootstrap a workstream (a workspace before crew 8.0), add several
  repos to one, register repos with crew, clone repos into crew, bootstrap from GitHub, or says
  "get this repo into crew" / "set up crew for X".
user-invocable: true
---

Set up a crew workstream with the user, one question at a time. $ARGUMENTS may name it
(`<project>/<workstream>`; the first one of a project is usually `<project>/main`).
(crew's page — bare `crew`, Set up — does the same with forms; this is the conversation.)

1. `crew ls repos` and `crew ls workstreams` first — never re-add what exists.
   `crew add repo --scan` lists the checkouts already on this machine (`known` ones are in
   the pool) — offer the `new` ones.
2. Ask what the workstream is for, which project it goes under, and which repos belong in it: a path on disk, a git URL,
   or a pick from GitHub — `gh auth status`, then `gh repo list <owner> --json
   name,url,description --limit 100` and offer the names (no `gh`: ask for URLs). For each
   repo not in the pool: `crew add repo <name> <url>` (cloned into
   `~/.crew/projects/<name>`; names are `a-z 0-9 -`),
   or `crew add repo <name> --path=<dir>` for a checkout they already have (a bare path
   is refused; the repo's own origin becomes its identity). Then read the repo — README, Makefile,
   package.json, pyproject.toml, mise.toml — for how it installs and runs. If it needs more
   than the lockfile to install (model weights, a `make` target), propose the setup command:
   `--setup="…"`. If the README or Makefile mentions secrets, sops, 1Password or a
   `get-env` target, propose the env command that writes the checkout's env files:
   `--env-cmd="make get-env"` — it runs after the install. Skip otherwise; most repos
   have none. Both land with `crew add repo <name> --setup=… --env-cmd=…` on an existing
   repo.
3. Dev servers, per repo: `crew dev setup <repo>` shows what `package.json` offers;
   confirm the port and command, then `crew dev setup <repo> --apply --port=<p>` or
   `crew dev add <repo> --name=<n> --port=<p> --cmd="<c>"` (no `--port` for a worker
   that does not listen). Remind them the command must
   bind `$PORT`. A server under the wrong name: `crew dev add <repo> --name=<new>
   --rename=<old>` keeps its scoped bindings.
4. Bindings: `crew add binding <repo> --scan` for each repo; show the proposals; apply
   the unambiguous ones with `--apply`, ask about any marked ambiguous. A monorepo — one
   repo with several dev servers — binds per server when its servers want different
   siblings: `crew add binding <repo>/<server> --var=… --url=…`, and `crew add binding
   <repo>/<server> --scan` reads the env files under that server's `--dir`. A fresh clone has no
   env files to scan, so propose from the README instead (`crew add binding <repo>
   --var=X --url=<proj[/server]>`) and run `--scan` again once a workstream exists. Before
   adding one by hand, `--dry-run` shows the value it gets in every workstream — show it.
5. Prove it: `crew check repo <name> --wait` per repo — a fresh checkout through
   install, env command and a smoke of its servers, then removed. `✗`: `crew setup logs
   check/<name> <name>` (or `crew fix check/<name> --print`) says what failed; fix the
   config (`--setup`, `--env-cmd`, the `dev add` command, `$PORT`), check again. Do not go
   on to the workstream with a failing check — every workstream would hit the same wall.
6. One call: `crew add workstream <project>/main a b …` (the project is made with it). It
   returns at once — one runner per repo installs in the background. Poll `crew setup status
   <project>/main` (exit 2 while running); a `✗` row is recorded the moment it fails — `crew
   fix <project>/main --print` has the evidence, fix it, `crew verify <project>/main <repo>` —
   while the others still install. Relay the final table. A later repo for the same
   workstream is `crew add repo <project>/main <repo>`; another line of work with the same
   repos is `crew add workstream <project>/<name> --like=<project>/main`.
7. Check it works: `crew dev start <project>/main`, relay the URLs and `!` lines, then
   `crew dev check <project>/main --wait`. Every row `running`? Hand them `crew claude
   <project>/main` (or `crew launch <project>/main`). Otherwise fix what the check names.

A repo name the user spoke may be misheard: match it against `gh repo list` and the scan, and say
which one you took. Installs are heavy; on a small machine (`free -m`) prove repos one at a time.

Ask with real options where they exist (which repos, which script, which port); free text
for names. Never print binding values.
