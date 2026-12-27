// The front page. A line runs down its left side, one lane per workstream in the example (a web shop:
// search, checkout, upgrade). A lane changes colour at the very row that changes that workstream's state:
// amber works, red failed, blue needs you, green is done.
import { imageSize, INSTALL_LINE, page, REPO_URL, siteFooter } from './layout';

type Tone = 'amber' | 'blue' | 'green' | 'red';

type Step = {
  title: string;
  why: string;
  // Which lane its number sits on, and that lane's state.
  lane: number;
  tone: Tone;
  // Its lanes, each in the colour the step before left it in.
  drawing: string;
  example: string;
};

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

// The lanes, in percent of the gutter: search, checkout, upgrade. Before the split, all three run on CHECKOUT.
const SEARCH = 18;
const CHECKOUT = 50;
const UPGRADE = 82;

const END = 'V100';

// On a narrow screen the address breaks after a slash, not inside a name.
const install = (): string => `<div class="install">
<code>${INSTALL_LINE.replace(/([^/:])\/(?!\/)/g, '$1/<wbr>')}</code>
<button type="button" class="btn primary" data-copy="${INSTALL_LINE}">Copy</button>
</div>`;

const dot = (tone?: Tone): string => `<i class="dot${tone ? ` ${tone}` : ''}" aria-hidden="true"></i>`;

// A stretch of a lane in one state. A working one has sparks running down it, but for one that fails in the
// same step: they would run on under the red.
const stretch = (d: string, tone: Tone): string => `<path class="${tone}" d="${d}"/>`;
const working = (d: string): string => `${stretch(d, 'amber')}<path class="spark" d="${d}"/>`;

// Put in the row where a workstream's state changes: from that row down to the end of the step, its lane
// is this colour. It takes its height from the row, so it holds at every width.
const turn = (lane: number, tone: Tone): string =>
  `<i class="turn ${tone}" style="--x: ${lane / 100}" aria-hidden="true"></i>`;

const lanes = (paths: string, only = ''): string =>
  `<svg class="lanes${only && ` ${only}`}" aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none">${paths}</svg>`;

// All three straight through a step.
const straight = (search: Tone, checkout: Tone, upgrade: Tone): string => {
  const lane = (x: number, tone: Tone): string => {
    const d = `M${x} 0${END}`;

    return tone === 'amber' ? working(d) : stretch(d, tone);
  };

  return lanes([lane(SEARCH, search), lane(CHECKOUT, checkout), lane(UPGRADE, upgrade)].join(''));
};

const bend = (way: 'in' | 'out', tone: Tone): string =>
  `<div class="bend ${way} ${tone}" aria-hidden="true"><i></i><i></i></div>`;

// The split into three. Stacked cards make a taller step, where the same share of it would stretch the fork.
const split = (from: number, to: number): string => {
  const fork = (lane: number): string =>
    `M${CHECKOUT} ${from}C${CHECKOUT} ${(from + to) / 2 + 3} ${lane} ${(from + to) / 2 - 3} ${lane} ${to}${END}`;

  return [working(`M${CHECKOUT} 0${END}`), working(fork(SEARCH)), stretch(fork(UPGRADE), 'amber')].join('');
};

const BAG =
  '<svg aria-hidden="true" width="17" height="17" viewBox="0 0 17 17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M2.5 5.5h12l-1 9.5h-10zM5.5 7.5v-3a3 3 0 0 1 6 0v3"/></svg>';
const SHIRT =
  '<svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="#fff"><path d="M8 3 3 6.5 4.5 11l2-.8V21h11V10.2l2 .8L21 6.5 16 3c-.8 1.8-2.2 2.6-4 2.6S8.8 4.8 8 3Z"/></svg>';

const shirt = (name: string, price: string, colour: string): string =>
  `<span class="item"><i style="--shirt: ${colour}">${SHIRT}</i>${name}<b>${price}</b></span>`;

const sum = (name: string, price: string, isTotal = false): string =>
  `<span class="sum${isTotal ? ' total' : ''}"><span>${name}</span><span>${price}</span></span>`;

type Workstream = { name: string; job: string; port: number; view: string; isBroken?: boolean };

const WORKSTREAMS: Workstream[] = [
  {
    name: 'search',
    job: 'Claude is adding product search',
    port: 54010,
    view: `<span class="field">shirt</span>${shirt('Blue shirt', '€29', '#2f62c9')}${shirt('Rust shirt', '€32', '#b4552d')}`,
  },
  {
    name: 'checkout',
    job: 'Claude is fixing the checkout',
    port: 54030,
    view: `${sum('Blue shirt', '€29.00')}${sum('Shipping', '€5.00')}${sum('Total', '€34.00', true)}<span class="pay">Pay now</span>`,
  },
  {
    name: 'upgrade',
    job: 'Claude is upgrading React',
    port: 54050,
    view: '<b>Build failed</b><code>src/main.tsx:4<br>“render” is not exported by “react-dom”</code><span class="rest">and 13 more errors</span>',
    isBroken: true,
  },
];

const workstream = ({ name, job, port, view, isBroken }: Workstream): string => `<div class="copy"><div class="box">
<div>
<span class="label">Workstream</span>
<h3>${name}</h3>
<p class="job">${dot('amber')}${job}</p>
<ul>
<li>${dot(isBroken ? 'red' : 'green')}<span>frontend</span><small>${isBroken ? `${turn(UPGRADE, 'red')}build failed` : 'running'}</small></li>
<li>${dot('green')}<span>backend</span><small>running</small></li>
<li>${dot()}<span>infra</span><small>own branch</small></li>
</ul>
</div>
<div class="window${isBroken ? ' broken' : ''}"><span class="url">localhost:${port}</span><span class="shop">${BAG}Web shop</span><div class="view">${view}</div></div>
</div></div>`;

// A finished session, with the turn of its lane when this row is where it finishes.
const done = (name: string, finished = '', state = 'done'): string =>
  `<li>${dot('green')}<span>webshop/${name}</span><small>${finished}${state}</small></li>`;

const place = (name: string, what: string, sessions: string[]): string => `<div>
<h3>${name}</h3>
<p>${what}</p>
<ul class="sessions">${sessions.join('')}</ul>
</div>`;

const STEPS: Step[] = [
  {
    title: 'Say what you work on',
    why: 'One session, called Setup, gets everything ready. It clones your repos, works out how they start and connects them. You ask in plain words and never write a config file.',
    lane: CHECKOUT,
    tone: 'amber',
    drawing: lanes(working(`M${CHECKOUT} 0${END}`)),
    example: `<ul class="asks">
<li>Find my repos and set up the ones I work on</li>
<li>Start a new piece of work for the checkout bug</li>
<li>Why won’t the API start?</li>
</ul>`,
  },
  {
    title: 'Every agent gets its own app',
    why: 'Start a workstream for each thing you’re working on. It’s a full copy of your app: every repo on its own branch, the servers running, and one agent in charge. A broken build in one doesn’t touch the others.',
    lane: CHECKOUT,
    tone: 'amber',
    drawing: lanes(split(22, 44), 'across') + lanes(split(13, 21), 'stacked'),
    example: `<div>
<div class="app">Your web shop</div>
<div class="copies">
${WORKSTREAMS.map(workstream).join('\n')}
</div>
</div>`,
  },
  {
    title: 'It reads the logs, so you don’t have to',
    why: 'Each session knows which servers are its own and can read what they print. It finds the error, fixes it, restarts and checks. No more pasting stack traces.',
    lane: UPGRADE,
    tone: 'red',
    drawing: straight('amber', 'amber', 'red'),
    example: `<div class="run">
<p class="said you">› The upgrade broke the build, can you look?</p>
<p class="cmd">crew dev logs webshop/upgrade web</p>
<p>src/main.tsx:4</p>
<p class="bad">“render” is not exported by “react-dom”</p>
<p class="said">The new React dropped render. I’ll move us to createRoot and fix the other 13 errors.</p>
<p class="cmd">edit src/main.tsx</p>
<p class="cmd">npm run build</p>
<p class="good">${turn(UPGRADE, 'green')}✓ built in 4.12s</p>
<p class="cmd">crew dev restart webshop/upgrade</p>
<p class="cmd">crew dev check webshop/upgrade --wait</p>
<p class="said">The build passes, and both servers are up again.</p>
</div>`,
  },
  {
    title: 'It stops only when it needs you',
    why: 'Agents carry on by themselves. When one needs a yes, a choice or a plan approved, it waits and tells you. The others keep going.',
    lane: CHECKOUT,
    tone: 'amber',
    drawing: straight('amber', 'amber', 'green'),
    example: `<div class="ask" role="img" aria-label="The checkout workstream asks to run a database migration, with Deny and Allow">
<div>${turn(CHECKOUT, 'blue')}<span class="from">webshop/checkout asks</span><b>Run a command?</b></div>
<code>$ uv run alembic upgrade head</code>
<div class="answers"><span class="hint">Click, or say “allow”</span><span class="answer">Deny</span><span class="answer yes"><span>${turn(CHECKOUT, 'amber')}Allow</span></span></div>
</div>
<ul class="sessions meanwhile">${done('search', turn(SEARCH, 'green'), 'done meanwhile')}</ul>`,
  },
  {
    title: 'Close the laptop, the work goes on',
    why: 'Add any machine you can reach over SSH and put workstreams on it. Their agents, builds and servers run there and keep going when your laptop is closed. It’s all on the same page.',
    lane: CHECKOUT,
    tone: 'amber',
    drawing: straight('green', 'amber', 'green'),
    example: `<div class="places">
${place('This Mac', 'Where you sit', [done('search')])}
${place('Build box', 'A Linux VM, over SSH', [done('checkout', turn(CHECKOUT, 'green')), done('upgrade')])}
${place('Your phone', 'The same page, while your Mac is on', [done('checkout')])}
</div>`,
  },
];

const step = ({ title, why, lane, tone, drawing, example }: Step, index: number): string => `<li>
<div class="rail" aria-hidden="true">${drawing}<span class="stop ${tone}" style="--x: ${lane / 100}">${index + 1}</span></div>
<div class="what">
<div><h2>${title}</h2><p class="why">${why}</p></div>
${example}
</div>
</li>`;

const shot = (attribute: 'src' | 'srcset', name: string): string => {
  const src = `/images/site/${name}.png`;
  const { width, height } = imageSize(src);

  return `${attribute}="${src}" width="${width}" height="${height}"`;
};

export function landingPage(): string {
  const body = `<header>
<div class="wrap hero">
<h1><span>All your coding agents on one page.</span> <span class="dim">On every machine you own.</span></h1>
<p class="lede">Each piece of work gets its own copy of your stack, with the servers running and a Claude Code session in charge of it.</p>
${install()}
<p class="after"><span>Then run <code>crew</code>.</span> <span>macOS and Linux · your own Claude Code login</span></p>
</div>
<div class="wrap screen">
<picture>
<source media="(max-width: 560px)" ${shot('srcset', 'setup-narrow')}>
<source media="(max-width: 960px)" ${shot('srcset', 'setup-medium')}>
<img ${shot('src', 'setup-wide')} alt="Setup, the session that sets things up, adding a web shop's frontend, backend and infra repos, with the checks each one goes through beside it">
</picture>
</div>
</header>

<main class="wrap">
${bend('in', 'amber')}
<ol class="steps" aria-label="How it works">
${STEPS.map(step).join('\n')}
</ol>
<div class="join" aria-hidden="true">${lanes(
    [
      stretch(`M${SEARCH} 0C${SEARCH} 60 ${CHECKOUT} 40 ${CHECKOUT} 100`, 'green'),
      stretch(`M${CHECKOUT} 0V101`, 'green'),
      stretch(`M${UPGRADE} 0C${UPGRADE} 60 ${CHECKOUT} 40 ${CHECKOUT} 100`, 'green'),
    ].join(''),
  )}</div>
${bend('out', 'green')}
<section class="closing" aria-label="Install">
<h2>Give it five minutes.</h2>
${install()}
</section>
<section class="fine" aria-label="Good to know">
<div><h3>Free and open source</h3><p>MIT licensed. Sessions run on your own Claude Code login.</p></div>
<div><h3>Voice is optional</h3><p>Dictation needs your own Soniox key. Talking to the page needs Jev and Anthropic keys too. What you say, what the page shows and some of what your sessions write then goes to those three. <a href="/guides/chat/#privacy-and-cost">What is sent, and what it costs.</a></p></div>
<div><h3>Still young</h3><p>I build crew with crew every day. <a href="${REPO_URL}/issues">Tell me when it breaks.</a></p></div>
</section>
</main>
${siteFooter()}
${COPY_SCRIPT}`;

  return page({
    title: 'Crew · All your coding agents on one page',
    description:
      'All your coding agents on one page, on every machine you own. crew gives every piece of work its own copy of your stack, with the servers running and a Claude Code session in charge of it.',
    path: '/',
    section: 'home',
    body,
    bodyClass: 'home',
  });
}
