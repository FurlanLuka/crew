---
name: open-on-device
description: >
  Opens a crew dev server on a phone, iPad or another computer, and finds out why a --proxy URL works
  here but not there (nip.io, Tailscale, HTTPS). Use when a crew LAN hostname fails elsewhere or the
  user wants a dev server on another device. This is crew's dev proxy: "proxy solo", "proxy review" or
  "use proxy" for building and reviewing means the separate proxy plugin (proxy:solo, proxy:pr-review).
user-invocable: true
---

You see only this machine; the user is your eyes on the other one. Say so, then go in this order and
stop at the first thing that is wrong.

1. **Is it proxied?** `crew dev status $ARGUMENTS`: URLs carry a domain, not `localhost`. If not,
   `crew dev restart <ref> --proxy`.
2. **Does it work here?** `crew dev check <ref>`, then `crew dev proxy status`. `up (not listening)`
   means the port is taken. Do not send the user to test a server that is down.
3. **Which way in?** `crew config show`. A `server_ip` starting `100.` is Tailscale: the
   other device must have Tailscale on, signed in to the same tailnet. Any other private address needs the same
   Wi-Fi, no guest network, no VPN.
4. **Ask them to open** `http://<server_ip>/` there (`:<proxy_port>` when it is not 80). It is the proxy's own page.
   - It loads: the hostname is the problem. The network's DNS refuses `nip.io` (router rebind protection,
     NextDNS, Pi-hole, iOS Private Relay). Allow it there, or `crew config set domain <own wildcard domain>`.
   - It does not load: the device cannot reach this machine, or a firewall drops ports 80 and 443 on that
     address. On a rented server, prefer Tailscale over opening those ports to the internet.
5. **Off this network, or either of those cannot be fixed**: Tailscale. `crew config set server_ip $(tailscale ip -4)`,
   then `crew dev restart <ref> --proxy`. Ask before changing the setting: every proxied URL changes with it.
6. **Microphone, camera or a certificate warning**: the page needs HTTPS the device trusts. `crew dev proxy
   trust` prints the steps, once per device.

Chat on the phone is not this: `crew server tailscale serve`, then `crew server phones add`.
