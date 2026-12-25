import { INSTALL_LINE, page, REPO_URL } from './layout';

// Inline because it is the only script on the site and the install line is the page's main action.
const COPY_SCRIPT = `<script>
document.querySelectorAll('[data-copy]').forEach((button) => {
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(button.getAttribute('data-copy'));
      button.textContent = 'Copied';
    } catch {
      button.textContent = 'Select it';
    }
    setTimeout(() => { button.textContent = 'Copy'; }, 1600);
  });
});
</script>`;

export function landingPage(): string {
  const body = `<header class="wrap hero">
<h1>All your coding agents on one page.<br><span class="dim">On every machine you own.</span></h1>
<p class="lede">Your laptop, a big VM, the box under your desk. Run Claude Code sessions on all of them, each piece of work in its own copy of your stack, and drive every one from a single page. Type to them, or talk to them.</p>
<div class="install">
<code>${INSTALL_LINE}</code>
<button type="button" class="btn quiet small" data-copy="${INSTALL_LINE}">Copy</button>
</div>
<p class="after">Then run <code>crew</code>. macOS and Linux · add any machine you can SSH into · your own Claude Code login</p>
</header>

<section class="wrap" aria-label="Chat" style="padding-top: 56px">
<img class="shot" src="/images/voice-os/hero.png" alt="Chat: a session on another machine with its work stream and dev servers, and the other active sessions as tabs">
<p class="caption"><span class="dot amber"></span>This session runs on Build box, a Linux VM. You are working with it from a Mac.</p>
</section>

<section class="wrap machines" aria-label="Every machine">
<div class="text">
<span class="kicker">Every machine, one page</span>
<h2>Your laptop is the cockpit. The work runs wherever it's fastest.</h2>
<p>Point crew at a machine you can SSH into and its sessions show up next to yours: same page, same tabs, same alerts. The heavy builds, the dev servers and the Claude sessions stay over there. Only your words and their answers travel.</p>
</div>
<div class="diagram" role="img" aria-label="This Mac, the main, connected over SSH to Build box and Lab box, each running its own sessions">
<div class="mach you">
<span class="kicker">Main · in front of you</span>
<h4><span class="dot"></span>This Mac</h4>
<span class="host">the page, your keys</span>
<div class="chip"><span class="dot amber"></span>store-front/main<small>running</small></div>
<div class="chip"><span class="dot grey"></span>checkout<small>idle</small></div>
</div>
<div class="link"><i></i>ssh<i></i></div>
<div class="mach">
<span class="kicker">Remote</span>
<h4><span class="dot"></span>Build box</h4>
<span class="host">dev@store-vm · Linux VM</span>
<div class="chip"><span class="dot amber"></span>store-front/wrk2<small>running</small></div>
<div class="chip"><span class="dot red"></span>signals/wrk1<small>asks you</small></div>
<div class="chip faint">web · api<small>dev servers up</small></div>
</div>
<div class="link"><i></i>ssh<i></i></div>
<div class="mach">
<span class="kicker">Remote</span>
<h4><span class="dot red"></span>Lab box</h4>
<span class="host">dev@lab-vm · out of reach</span>
<div class="chip"><span class="dot amber"></span>admin/wrk3<small>still working</small></div>
<span class="host">Its sessions keep going. Your words wait and are sent when it's back.</span>
</div>
</div>
<div class="facts-row">
<div class="fact"><b>Add it with its SSH host</b><p>Install crew there, run <code>crew server remote</code>, then add the host in Set up. No ports to open and nothing exposed. It rides the SSH you already use.</p></div>
<div class="fact"><b>Every session in one list</b><p>Home lists every machine's sessions with whatever waits on you first, each with the machine it runs on.</p></div>
<div class="fact"><b>Links drop. Work doesn't.</b><p>Close the laptop, lose the Wi-Fi. Sessions over there keep working, and what you sent meanwhile goes when the link is back.</p></div>
<div class="fact"><b>One crew everywhere</b><p>Update the main and it brings its remotes along. Logs from every machine come back in one query, and any machine can post to your Discord.</p></div>
</div>
<a class="more" href="/guides/chat/#other-machines">How other machines work →</a>
</section>

<section class="wrap split" aria-label="Two ways in" style="padding-top: 120px">
<div class="text">
<span class="kicker">Type it or say it</span>
<h2 class="big">Chat when you type. Voice OS when you talk.</h2>
<p>In Chat, what you type goes to the session on screen, word for word, and the mic only dictates into the box. In the Voice OS tab you speak or click: every button is something you can say, crew picks the action, and anything hard to take back asks first.</p>
</div>
<div class="talk panel">
<p class="say you"><span class="who">you</span>show the dev servers</p>
<p class="say vo"><span class="who">voice os</span>Opened store-front's dev servers beside it.</p>
<p class="say you"><span class="who">you</span>allow</p>
<p class="say vo"><span class="who">voice os</span>Allowed npm test for store-front, once.</p>
<p class="say you"><span class="who">you</span>tell checkout: add a retry with backoff to the payment client</p>
<p class="say you"><span class="who">you</span>send</p>
<p class="say vo"><span class="who">voice os</span>Checkout is done. Retries back off from 200 ms to 3.2 s, all 41 payment tests pass.</p>
</div>
</section>

<section class="wrap cols" aria-label="What it does" style="padding-top: 120px">
<div class="col">
<h3>Every piece of work gets its own stack</h3>
<p>A worktree per feature with all its repos, dev servers on ports that stay put, and env vars that point the services at each other. crew checks it all starts before you touch it.</p>
</div>
<div class="col">
<h3>Answer what waits on you</h3>
<p>Permissions, plans and questions dock above the box with their answers as buttons. Click one, or say "allow" or "approve the plan" in Voice OS, and the session carries on.</p>
</div>
<div class="col">
<h3>Hand it what you see</h3>
<p>Paste a screenshot or drop a log on a session's page and it goes along with your next words, to a session on this machine or any other.</p>
</div>
</section>

<section class="wrap" aria-label="Home" style="padding-top: 80px">
<img class="shot" src="/images/voice-os/active.png" alt="Home: sessions on two machines, the one asking a question first, and a card for each machine">
<p class="caption">Home: every machine's sessions in one list, a card per machine, and Lab box out of reach without anything stopping.</p>
</section>

<section class="wrap split reverse" aria-label="Set up" style="padding-top: 120px">
<div style="flex: 1 1 520px; min-width: 0">
<img class="shot" src="/images/setup/chat.png" alt="Set up with Claude adding a repo, each crew command it ran with a recorded line under it">
</div>
<div class="text" style="flex-basis: 320px">
<span class="kicker">Setting it up</span>
<h2>Or just ask the Claude that lives in Set up.</h2>
<p>"Add the store api and store app repos from ~/code, wire the app's API URL to the API, and make a workspace with both." It runs the commands, checks every server starts, and shows you each one.</p>
</div>
</section>

<section class="wrap split" aria-label="Away from the desk" style="padding-top: 120px; gap: 56px">
<div class="text">
<span class="kicker">Away from the desk</span>
<h2>Walk the dog, keep shipping.</h2>
<p>The page works on your phone as an app on the home screen, Chat and Voice OS both. Sessions can post screenshots and summaries to a text channel on your own Discord when you ask.</p>
</div>
<div style="flex: 0 1 300px; min-width: 0">
<img class="shot" src="/images/voice-os/phone.png" alt="Chat on a phone">
</div>
</section>

<section class="wrap" aria-label="Costs and data" style="padding-top: 120px">
<div class="cols facts panel">
<div class="col">
<span class="kicker">What it costs</span>
<p>crew is free. Sessions run on your own Claude Code login. Soniox bills Chat's dictation by audio time. The Voice OS tab runs on your own Soniox, Jev and Anthropic keys: Soniox bills the time voice is on, each request is a small Jev call or two and sometimes a Claude Haiku one, and news is one Haiku call at most per finished turn.</p>
</div>
<div class="col">
<span class="kicker">Where your data goes</span>
<p>In Chat your voice goes only to Soniox, to become text. The Voice OS tab sends your voice to Soniox, and what you say with what its cards show to Soniox, Jev and Anthropic; a finished turn goes to Anthropic to become news unless its session worded that itself. Keys, notes and logs stay on your machine, and recordings are never kept.</p>
</div>
<div class="col">
<span class="kicker">Where it stands</span>
<p>Young and moving fast. I build crew with crew every day, and every change goes through thousands of tests before it merges. <a href="${REPO_URL}/issues">Tell me when it breaks.</a></p>
</div>
</div>
</section>

<footer class="wrap closing">
<h2>Give it five minutes.</h2>
<div class="row">
<a class="btn primary" href="/start/">Install crew</a>
<a class="btn quiet" href="${REPO_URL}">Star it on GitHub</a>
</div>
<p class="fineprint">MIT licensed</p>
</footer>
${COPY_SCRIPT}`;

  return page({
    title: 'Crew · All your coding agents on one page',
    description:
      'All your coding agents on one page, on every machine you own. crew gives every piece of work its own copy of your stack, and its page drives every Claude Code session, here or over SSH, typed to in Chat or spoken to in Voice OS.',
    path: '/',
    section: 'home',
    body,
  });
}

export function startPage(): string {
  const body = `<header class="wrap page-head" style="max-width: 860px">
<span class="kicker">Get started</span>
<h1>From nothing to working with your first session.</h1>
<p>About five minutes, most of it crew making the first copy of your repos while you watch.</p>
</header>

<section class="wrap" aria-label="Steps">
<div class="step">
<span class="num">1</span>
<div class="body">
<h2>Install crew</h2>
<p>One line on macOS or Linux. It puts <code>crew</code> in your path and nothing else. git and tmux are the only things it needs, and if one is missing <code>crew doctor --install</code> sorts it out.</p>
<code class="codeblock">${INSTALL_LINE}</code>
</div>
</div>
<div class="step">
<span class="num">2</span>
<div class="body">
<h2>Run it, and tick your repos</h2>
<p>Bare <code>crew</code> starts its server and opens the page. The first time, it finds the git repos you already have, you tick the ones you work on and group them into a workspace. Then it makes the first working copy of all of them, installs and starts the dev servers, and shows you each step.</p>
<code class="codeblock">crew</code>
<img class="shot" src="/images/setup/first-run.png" alt="The first run: crew lists the git checkouts it found, each ticked, with the commands it will run" style="margin-top: 8px">
</div>
</div>
<div class="step">
<span class="num">3</span>
<div class="body">
<h2>Add a key, if you want one</h2>
<p>Chat needs none to type to your sessions; a Soniox key adds dictation. The Voice OS tab, for speaking and clicking, needs a Jev key and an Anthropic key beside it. Each is kept on your machine, readable only by you, and the sessions themselves run on your own Claude Code login.</p>
</div>
</div>
<div class="step">
<span class="num">4</span>
<div class="body">
<h2>Open Chat and write to it</h2>
<p>"Run the tests." "Checkout, add a retry." The session on screen gets your words, word for word, and anything that needs you docks above the box with its answers as buttons. In the Voice OS tab, say it instead.</p>
<img class="shot" src="/images/voice-os/question.png" alt="A session's question docked above the text box, with its options as buttons" style="margin-top: 8px">
</div>
</div>
</section>

<section class="wrap next" aria-label="Next">
<a class="tile" href="/guides/first-worktree/"><span class="kicker">Next</span><b>The tutorials</b><span>From installing crew to a second machine, step by step on the page.</span></a>
<a class="tile" href="/guides/chat/"><span class="kicker">Or</span><b>The Chat guide</b><span>Everything Chat does, in full.</span></a>
<a class="tile" href="/guides/voice-os/"><span class="kicker">Or</span><b>The Voice OS guide</b><span>Talking to your sessions: its keys, its words, what it sends where.</span></a>
</section>`;

  return page({
    title: 'Get started · Crew',
    description: 'Install crew, tick your repos and start working with your first session, by typing or by voice. About five minutes.',
    path: '/start/',
    section: 'start',
    body,
  });
}
