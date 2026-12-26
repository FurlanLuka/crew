# Dev servers, the proxy and other devices

Starting, checking and reading servers; opening one on a phone; HTTPS.

Older lines here say "project" for a repo, "workspace" for a project and "worktree" for a
workstream: the words before crew 8.0. The commands spelled that way still work; prefer the new
ones (`crew ls repos`, `crew add workstream`, `crew rm workstream`).

```
crew dev start <project>[/<workstream>] [--proxy]
crew dev stop [<project>[/<workstream>]]
crew dev restart <project>[/<workstream>] [--proxy]
crew dev logs <project>[/<workstream>] <server> [-f|--follow] [--lines=<n>]
crew dev check <project>[/<workstream>] [--wait]                  <project>/<server>\t<running|died|not listening>\t<port>\t<took>\t<detail>
crew dev proxy [status|trust [--install]|stop]
crew dev tui <project>[/<workstream>]                              the launch page (TUI), as crew launch <ref>
```

- Every server runs in a tmux window of session `crew-dev-<ws>--<wt>` with `PORT` set and
  the project's resolved bindings exported. URLs are `http://localhost:<port>`; `--proxy`
  adds `http://<server>--<ws>--<wt>.<domain>` for other devices.
- Ports are reserved per worktree and reused on restart, so a URL from `crew env` stays valid.
- **After a start, check.** `crew dev start` returns as soon as the panes are up; then
  `crew dev check <ref> --wait` watches each server until it listens, dies, or a minute
  passes and says which `died` (log tail in the detail) or is `not listening` on its port —
  a failure when a binding points at it, a note when nothing does (a queue worker registered
  with a port). Bare `dev check` is one look now, for servers that have been up a while.
  Exit 1 on a failure; `crew fix <ref> --print` then has the evidence. The smoke at creation
  and `verify` apply the same tests with the same patience.
- **Read the end of `crew dev start` and relay it verbatim.** After the URLs: a resolution
  count, anything left alone, then `!` blocks — an env value pointing at a port crew gave to
  something else, or at a sibling's configured port while it runs elsewhere, or a proxy
  session that came up with nothing listening. Servers still start (warn, never block); the
  block is the one place a wrong URL is visible before it fails at runtime. `--json` gives
  the same as `{ref, urls, resolutions, conflicts, warnings, health}`.
- `stop` and `status` with a bare workspace mean all its worktrees. `crew dev stop` (and
  `crew kill`) never stop crew's server — it is not a dev session.

**Proxy on other devices.** `--proxy` runs one reverse proxy on `<server_ip>:<proxy_port>`
(`crew config show`; default the Wi-Fi IP and 80, domain `<server_ip>.nip.io`). Its own page
at `http://<server_ip>:<proxy_port>/` lists every proxied URL — `crew dev start` prints it.
Crew can only see this machine, so when a URL works here and not on a phone, have the user
open that page there and branch on the answer:
- It loads → the hostname is the problem: `<ip>.nip.io` resolves to a private IP, which
  router DNS rebind protection (Fritz!Box, UniFi, dnsmasq, Pi-hole), NextDNS or iOS Private
  Relay refuse. Fixes: allow `nip.io` in the router/resolver, turn off *Limit IP Address
  Tracking* for that Wi-Fi on the iPhone, or `crew config set domain <own wildcard domain>`.
- It does not load → the device cannot reach this machine: different network, guest/AP
  isolation, VPN, cellular.
- Tailscale sidesteps both: `crew config set server_ip $(tailscale ip -4)`, then `crew dev
  restart <ref> --proxy` — the proxy is relaunched whenever its settings changed, and the
  URLs work off the LAN too.
Verify first that it is not this side: `crew dev proxy status` — `up` with the expected
domain and port, or `up (not listening)` (the port is taken; the pane's last line is in the
`!` warning `dev start` printed) or `down`. `crew dev proxy stop` kills the proxy alone.

**HTTPS on the proxy.** The proxy also serves every hostname over HTTPS on
`proxy_https_port` (443; `-1` turns it off) with a certificate from crew's own CA in
`~/.crew/tls/<domain>/` — one CA per domain, kept for good, and limited to that domain, so it
can vouch for nothing else. A device trusts it once: `crew dev proxy trust` prints the CA, its
SHA-256 and the steps (a phone downloads it from `http://<domain>/crew-ca.pem`, the status
page links it); `--install` trusts it on this Mac. Pin `server_ip` first: while it is
detected, the domain can flip between LAN and Tailscale IPs, and each domain has its own CA.
`crew dev proxy status` ends with `https up|not listening|off` and the port.
