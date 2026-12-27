import { INSTALL_LINE, page } from './layout';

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
<h2>Run it, and say which repo to start with</h2>
<p>Bare <code>crew</code> starts its server and opens the page. It checks that Claude Code is ready, then sets up your first project with you: tell Setup which repo to start with, or ask it to find them. It makes the first working copy, installs it, starts its dev server if it has one, and shows you each step. More repos can follow.</p>
<code class="codeblock">crew</code>
<img class="shot" src="/images/crew/first-repo.png" alt="A new crew: the row of four setup steps over Setup, waiting to hear which repo to add first" style="margin-top: 8px">
</div>
</div>
<div class="step">
<span class="num">3</span>
<div class="body">
<h2>Add a key, if you want one</h2>
<p>Clicking and typing need none; a Soniox key adds dictation, and a Jev key and an Anthropic key beside it let you talk to the page. Each is kept on your machine, readable only by you, and the sessions themselves run on your own Claude Code login.</p>
</div>
</div>
<div class="step">
<span class="num">4</span>
<div class="body">
<h2>Open Chat and write to it</h2>
<p>"Run the tests." "Add a retry to the payment client." The session on screen gets your words, word for word, and anything that needs you docks above the box with its answers as buttons. With voice on, say it instead.</p>
<img class="shot" src="/images/chat/question.png" alt="A session's question docked above the text box, with its options as buttons" style="margin-top: 8px">
</div>
</div>
</section>

<section class="wrap next" aria-label="Next">
<a class="tile" href="/guides/first-worktree/"><span class="kicker">Next</span><b>The tutorials</b><span>From installing crew to a second machine, step by step on the page.</span></a>
<a class="tile" href="/guides/chat/"><span class="kicker">Or</span><b>The Chat guide</b><span>Everything Chat does, in full.</span></a>
<a class="tile" href="/guides/chat-commands/"><span class="kicker">Or</span><b>Chat commands</b><span>Its / commands, and what you can say to it.</span></a>
</section>`;

  return page({
    title: 'Get started · Crew',
    description: 'Install crew, tell it which repos you work on and start working with your first session, by typing or by voice. About five minutes.',
    path: '/start/',
    section: 'start',
    body,
  });
}
