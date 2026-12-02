# From anywhere

crew's page lives on the machine that runs crew's server, and out of the box only that machine's
browser opens it, at a `localhost` link. That's fine at the desk. This tutorial is about the rest:
the page on another computer, on my phone, and sessions posting to my Discord when I ask them.

It builds on [the first two tutorials](1-install-and-first-worktree.md), and works the same whether
the server runs on your laptop or on a VM. The details are in
[Other devices](../concepts.md#other-devices), [Settings](../guides/setup.md#settings) and the
[Voice OS guide](../guides/voice-os.md).

## Two ways in

There are two ways to reach the page from somewhere else. **crew's proxy** gives it a real hostname
on your network that any device can open. An **SSH tunnel** forwards the page's port to the
computer you're on, so it opens as `localhost` there. The tunnel is the quick one from another
computer that already has SSH. A phone has its own way in, through the proxy or Tailscale, and
[On a phone](#on-a-phone) covers it.

The microphone matters for choosing. Browsers give it only to `localhost` and HTTPS pages. A tunnel
is `localhost`, so voice works at once. The proxy needs HTTPS, which crew serves with its own
certificate, and each device has to trust that once. Until it does, the proxy link works for typing
and clicking but not for voice.

## crew's proxy

crew's server starts the proxy and puts the page on it at `voice--os.<domain>`. You set it up in
**Set up** → **Settings** (it's in the machine picker), in the box called This machine.

![Settings on This Mac: crew v6.10.0 up to date; This machine with Server IP 192.168.1.20, SSH host dev-mac, an empty Proxy domain, HTTP port 80 and HTTPS 443, proxy answering, Save and Trust on other devices; Disk with Trash (3 removed checkouts, 2.1 GB) and Empty now, Left behind and Clean up; Move to another machine with Export… and Import…; crew's log](../images/setup/settings.png)

Two fields decide where the page lives:

- **Server IP** is how other devices reach this machine. crew detects it from the first network
  interface. Change it when that's the wrong one, for example to put in the Tailscale address.
- **Proxy domain** is the name the links use. Left empty it's `<server IP>.nip.io`, a public DNS
  name that resolves to that IP with no setup. Put your own in when you have one, with a wildcard
  record (`*.dev.example.com`) pointing at the server IP.

Press **Save**. Next to it, the dot says **proxy answering** once the proxy is up. A changed domain
reaches the page's own link when crew's server starts again. Type `/restart` in any session's box in
Voice OS to do that. It ends the running sessions until they start again, so I do it when nothing is
mid-task.

On a Linux VM the proxy wants ports 80 and 443. If it can't have them, put other ones in **HTTP
port** and **HTTPS port**, like 8080 and 8443.

### Trust the certificate

Press **Trust on other devices**. The page answers with a line like "On the other device, open
http://…/crew-ca.pem and trust crew's certificate", with its fingerprint. On an iPhone you open that
link in Safari, install the profile, then turn it on under Settings → General → About → Certificate
Trust Settings. Android and other computers have their own certificate screens. Check that the
fingerprint the device shows matches the one on the page. You do this once per device.

![This machine in Set up's Settings after Trust on other devices: open crew-ca.pem on the other device and trust it, with the certificate's fingerprint](../images/tutorials/trust-devices.png)

### When it doesn't load

When a proxy link doesn't load on a phone, it's nearly always one of two things. If the page doesn't
load at all, the phone can't reach the machine (another network, guest Wi-Fi isolation, a VPN,
cellular). If `http://<server IP>/` loads but the hostname doesn't, the phone's DNS is refusing
`nip.io`, which routers with rebind protection and iOS Private Relay do. Allow `nip.io` there, or use
a domain of your own. [Tailscale](https://tailscale.com) sidesteps both, and for a phone it's the
way I recommend (see [On a phone](#on-a-phone)).

## An SSH tunnel

Over SSH, bare `crew` prints the proxy link when the proxy reaches the page. When it doesn't, it
prints the tunnel to run instead:

```
crew is running on this machine, port 51234. From your computer:
  ssh -L 51234:localhost:51234 store-vm
then open http://localhost:51234/login?token=…
```

Run the `ssh -L` line on the computer you're sitting at, leave it open, and open the link it gives.
The host in that line comes from **SSH host** in Settings. Without one it says `<this machine>` and
you put your own alias there.

## On a phone

Voice OS on my phone is an app on the home screen. It opens full screen, stays signed in, and has
its own layout: Home with the sessions, a session's stream, and the box at the bottom, where I type
or dictate.

![store/main on a phone: back, the name and ⋯ at the top, the stream adding a search box to the catalog with a diff of CatalogPage.tsx, and the box at the bottom](../images/voice-os/phone.png)

Everything starts in Voice OS's **Settings** (the gear at the top right), under **Your phone**.
**New code** makes a QR code for one phone and says where it leads.

![Settings, Your phone: a QR code with three steps (scan it, add it to the home screen, open it from there), reached at voice--os.192.168.1.20.nip.io through crew's proxy, New code and Trust crew's certificate on the phone; the recommended Tailscale card with Tailscale running and signed in on this Mac, HTTPS for the tailnet still off with Turn it on in Tailscale, and Put Voice OS on Tailscale with Set it up; then two phones, iPhone and Work phone, each with Revoke](../images/voice-os/settings-your-phone.png)

### Through crew's proxy

Out of the box the code leads through crew's proxy, the one set up above, so it works on the same
network as the machine. The phone needs crew's certificate for the microphone (dictation), so press **Trust
crew's certificate on the phone…** first and do what it says on the phone (it's the same step as
[Trust the certificate](#trust-the-certificate)). Then make the code.

### Through Tailscale

[Tailscale](https://tailscale.com) is what I use and recommend. Only my own devices reach the page,
it works away from home, on cellular too, and the phone gets a real certificate, so there's nothing
to trust by hand. The **Reach it with Tailscale** card under the code is a checklist of three:

1. **Tailscale on this Mac**: install it, start it and sign in. The line ticks once it's running
   and signed in.
2. **HTTPS for your tailnet**: Tailscale gives the link its certificate, and it's off by default.
   **Turn it on in Tailscale** opens the admin page where you switch it on.
3. **Put Voice OS on Tailscale**: press **Set it up**. Voice OS is now at an `https://….ts.net`
   address on your tailnet, and the card says **On Tailscale**.

On the phone, install Tailscale and sign in with the same account. Make the code after this, so
it leads through Tailscale. **Stop serving** on the card takes Voice OS off your tailnet again.

### Save it to the home screen

Scan the code with the phone's camera. The page that opens shows how to save it: on an iPhone tap
**Share** in Safari and choose **Add to Home Screen**, on Android tap **Install**. From then on I open
it from the home screen and it's signed in.

![The iPhone install guide: Put Voice OS on your home screen, step 1 Tap Share below, step 2 Choose Add to Home Screen, and Use it in Safari instead](../images/voice-os/phone-install-iphone.png)

Each code is a key for one phone, shown once. The phones you added are listed under the card, with
when each was last opened, and **Revoke** cuts one off at once, saved app included.
[On your phone](../guides/voice-os.md#on-your-phone) in the Voice OS guide goes through the layout.

## Discord

With Discord set up, sessions post to a Discord server of your own when you ask them to: "send that
screenshot to Discord", "post the summary in Discord". It works for sessions on the main and on any
remote, and the main posts it with a bot of your own. Up to 10 files of 10 MB each go in one
message, and mentions in it never ping anyone. Nothing is posted unless you ask.

Voice OS's **Settings** (the gear at the top right) has a **Discord** section. Until it's set up it
says **Not set up** and lists the steps.

### Make the server and the bot

These are all in Discord.

1. Make a Discord server of your own, private, with a channel. crew picks a voice channel named
   **Voice OS** first, otherwise the only voice channel, or asks; messages go to that channel's own
   chat unless you pick a text channel.
2. Open the [Discord Developer Portal](https://discord.com/developers/applications), create an
   application, open **Bot**, and press **Reset Token** to get the bot's token. Keep it for the next
   step. The bot needs no privileged intents, so you can leave those switches off.
3. Invite the bot to your server: **OAuth2** → **URL Generator**, tick the `bot` scope, and the
   permissions **View Channel**, **Send Messages** and **Attach Files**. Open the generated URL and
   pick your server.

### Hand crew the token

The token is a secret, so the page never asks for it. Paste it in a terminal on the main instead:

```bash
crew server discord setup
```

It asks for the token and hides what you paste. crew checks it with Discord first, and a rejected
token saves nothing. Then it picks the server (the only one the bot is in), you (the server's owner)
and the channel, and checks the bot may View Channel, Send Messages and Attach Files there. When it
can't decide, it lists the options and says what to run again. Settings' Discord section then says
**Set up**.

To post to a text channel instead, pick it under **Messages** in the Discord section (or run
`crew server discord setup --text-channel=<name>`). **Turn off** removes the token; it asks first,
and **Keep it** backs out.

That's the whole tour. From here, [Voice OS commands](../guides/voice-os-commands.md) lists the
page's own `/` commands. Everything on these pages is also a crew command, listed in
[every command](../commands.md).
