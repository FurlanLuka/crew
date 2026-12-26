# Bindings, overrides, env

How repos in a workstream find each other: templates, scope, precedence.

Older lines here say "project" for a repo, "workspace" for a project and "worktree" for a
workstream: the words before crew 8.0. The commands spelled that way still work; prefer the new
ones (`crew ls repos`, `crew add workstream`, `crew rm workstream`).

Projects reach each other over localhost, and crew allocates the ports, so no static value
in a `.env` can be right. A binding says which variable, and a template says how:

```
{{store-api}}                  http://localhost:<port>        the project's one server (URL)
{{store-api.host}}             localhost:<port>               for ws://, https://, a path: ws://{{store-api.host}}/rtc
{{store-api.port}}             <port>
{{checkout-api/worker}}        a named server, when the project has several; .host / .port after it
{{worktree}}  {{workspace}}    the names — agent-{{worktree}}, db_{{workspace}}_{{worktree}}
```

A value without tokens is used as-is — a **literal binding** (`--value=on`) is the
project-wide default for every worktree, the "project-level override"; a worktree override
still wins on top of it, and `duplicate` copies the source's overrides. Never put a secret
in a binding: bindings are exported. `{{url:x}}` / `{{port:x}}` is the pre-2.1 spelling —
still valid, never written by crew.

```
crew add binding <repo>[/<server>] --var=<VAR> (--url=<proj[/server]> | --host=<proj[/server]> | --port=<proj[/server]> | --value=<template>) [--dry-run] | --scan [--apply]
crew rm binding <repo>[/<server>] <var>
crew ls bindings <repo> [--check=<project>[/<workstream>]] [--preview]
crew add override <project>/<workstream> <VAR>=<value>
crew rm override <project>/<workstream> <VAR>
crew ls overrides <project>/<workstream>
crew env <project>[/<workstream>] <repo>[/<server>]
crew run <project>[/<workstream>] <repo>[/<server>] -- <command...>
```

- `--url=x` writes `{{x}}`, `--host=x` writes `{{x.host}}`, `--port=x` writes `{{x.port}}`;
  `--value` takes any template. `--scan` reads the project's `.env` files across every
  checkout and proposes bindings for values pointing at ports crew allocates; `--apply` adds
  the unambiguous ones. `--scan --json` is one row per proposal with a `status` of `proposed`,
  `already bound`, `ambiguous`, `added` or `failed`.
- **`--dry-run` saves nothing**: the binding is checked the way the add would check it and
  previewed in every worktree of the project — `<ref>\t<value | left alone — why>\t<running|stopped>`
  (a stopped worktree resolves against the ports it gets back on its next start); a refused
  draft exits 1 with the reason. `--json`: `{var, server, value, error?, previews: [{ref, value,
  resolved, running, detail}]}`. `ls bindings <p> --preview` is the same for every binding the
  project has, a `→` cell per row (`--json`: rows with `previews`). Use them before an add the
  user has to trust.
- **Scope.** The owner is `<project>` — every dev server of the project gets the var — or
  `<project>/<server>` — that server alone. A monorepo registered as one project with a
  `web` and a `worker` server binds `mono/web --var=STORE_API_URL --url=store-api` and
  `mono/worker --var=QUEUE_URL …`; a scoped binding wins over a project-wide one on the same
  var for its server. `ls bindings` shows the scope in its second column (`-` = every
  server); a scan under `<project>/<server>` reads env files in that server's `--dir`.
  `crew dev rm <p> <s>` takes the server's scoped bindings with it. Overrides are per var
  and beat both scopes.
- **`crew env <ref> <project>` is the project-wide set** — what an `eval` should take. A var
  bound only for one server is not on its stdout; the stderr table labels such rows `VAR
  (server)` and names `crew env <ref> <project>/<server>`, which prints that one server's
  full set. `crew run` takes the same `<project>[/<server>]`.
- Precedence per variable: worktree override > scoped binding (for its server) >
  project-wide binding > left alone. A template that only partly resolves is left alone
  whole — never a half-expanded URL; a scoped one that does not resolve leaves the var
  alone for its server, it does not fall back to the project-wide value.
- An override is also the acknowledgement for a binding that legitimately never resolves in
  one worktree. Override values can carry credentials: never print them back.
- `crew run` is how evals, scripts and CLIs crew does not start get the same URLs the dev
  servers got: cwd is the project's checkout, env is resolved, everything after `--` is the
  command untouched (`crew run … -- child --json` keeps the child's flag).
