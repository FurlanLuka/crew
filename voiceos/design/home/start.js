// The first run on the real page: a row of six steps over whatever is open, from signing in to the
// first project running. Each view is the page as it is while that step is the current one.
const START_STEPS = [
	['Get ready', 'Claude Code, and voice if you want it'],
	['Add your first project', 'Crew finds your repos and sets them up'],
	['Open its session', 'Say “open store-front”, or press it'],
	['Ask it something', 'It reads the code and answers'],
	['See your app', 'Say “dev servers”, then “open the page”'],
	['Go home', 'Press crew, at the top left'],
];
const FIRST_ASK = 'Find the repos on this Mac and help me pick the ones I work on';
const CODE_ASK = 'Explain how this repo is laid out';
const LOGS_ICON = '<svg viewBox="0 0 16 16"><path d="M3 4h10M3 8h10M3 12h6"/></svg>';
const MIC = '<button type="button" class="os-icon-btn os-mic" aria-label="Dictate"><svg viewBox="0 0 16 16"><rect x="6" y="2" width="4" height="8" rx="2"/><path d="M3.5 8a4.5 4.5 0 0 0 9 0M8 12.5V14"/></svg></button>';
const GO = 'data-go="next"';

// The box, with words waiting in it when the step is to send them.
const box = (title, words) => `<div class="os-composer-wrap"><div class="os-composer">${VOICE}<label class="os-box"><span class="sr-only">Message to ${title}</span><textarea rows="${words && small.matches ? Math.ceil(words.length / 23) : 1}" placeholder="${small.matches ? 'Message' : `Message ${title} · Enter sends`}">${words || ''}</textarea></label>
	${small.matches ? '' : '<div class="perm-wrap model-wrap"><button type="button" class="perm-chip model-chip">Opus 5.5 · 1M</button></div><div class="perm-wrap"><button type="button" class="perm-chip">auto</button></div>'}${MIC}
	<button type="button" class="btn primary os-send ${words ? 'hm-point' : ''}" ${words ? GO : ''} aria-label="Send"><svg viewBox="0 0 24 24"><path d="M12 19V5M6 11l6-6 6 6"/></svg></button></div></div>`;
const session = ({ title, tone, sub, buttons = '', stream, dock = '', words }) => `<section class="os-card os-main os-session"><div class="os-card-head"><div class="os-head-text"><h2>${title} ${dot(tone)}</h2><p class="os-sub">${sub}</p></div>${buttons ? `<div class="os-head-actions"><div class="os-pane-btns">${buttons}</div></div>` : ''}</div>
	<div class="os-stream session-stream">${stream}</div><div class="os-dock">${dock}${box(title, words)}</div></section>`;
const said = (text) => `<div class="line user">› ${text}</div>`;
const text = (html) => `<div class="line text"><div class="md"><p>${html}</p></div></div>`;
const ran = (what) => `<div class="line tool"><span class="c-amber">▸</span> ${what}</div>`;
const kept = (what) => `<div class="rec-line">✓ recorded · ${what}</div>`;
const thinking = (what, time) => `<div class="line working"><span class="working-dots"><i></i><i></i><i></i></span><span>${what}</span><span class="c-dim working-clock">${time}</span></div>`;

const crew = (rest) => session({ title: 'Crew', sub: 'always here · every machine', ...rest });
const ADDED = said(FIRST_ASK) + ran('run crew add project --scan') + text('I found 9 repos. Which ones do you work on?') + said('store-front, store-api')
	+ ran('run crew add workstream store-front/main store-front store-api') + kept('Workstream: store-front/main');
const FAILED = ran('run crew check repo store-api --wait') + '<div class="line result c-crit">  ✕ store-api needs Python 3.13, this Mac has 3.11</div>';

const serversButton = (isOn, isPointed) => `<button type="button" class="os-pane-btn ${isPointed ? 'hm-point' : ''}" aria-pressed="${isOn}" ${isPointed ? GO : ''}>${dot('good')} Dev servers</button>`;
const project = (rest, isOn = false, isPointed = false) => session({
	title: 'store-front', tone: 'good', sub: `main session · This Mac${small.matches ? '' : ' · branch crew/store-front/main'}`,
	buttons: `${serversButton(isOn, isPointed)}<button type="button" class="os-pane-btn">Tasks <span class="c-dim">0</span></button>${small.matches ? '' : '<button type="button" class="os-pane-btn">Tools</button>'}<button type="button" class="os-pane-btn">Agents</button>`,
	...rest,
});
const ANSWER = said(CODE_ASK) + ran('read store-front/package.json') + ran('list store-front/src')
	+ text('It is a React shop. <b>src/catalog</b> lists the products, <b>src/cart</b> holds the cart and checkout, and <b>src/api</b> is the only place that talks to store-api.')
	+ text('To change what a shopper sees, start in <b>src/catalog/CatalogPage.tsx</b>. Want me to try something small there?');
const server = (name, port, isPointed, isApp) => `<div class="os-item"><div class="os-row">${dot('good')}<b class="os-grow">${name}</b><button type="button" class="os-icon-btn sm" aria-label="${name} logs">${LOGS_ICON}</button>${isApp ? `<button type="button" class="os-icon-btn sm ${isPointed ? 'hm-point' : ''}" ${isPointed ? GO : ''} aria-label="Open ${name}">${OUT}</button>` : ''}</div><small class="os-mono c-dim">${port}</small></div>`;
const serversCard = (isPointed) => `<div class="os-sheet-wrap">${small.matches ? '<span class="os-scrim"></span>' : ''}<aside class="os-side">${small.matches ? '<span class="os-grabber"></span>' : ''}<div class="os-card-head"><div class="os-head-text"><h3>Dev servers</h3><p class="os-sub">store-front</p></div><button type="button" class="btn ghost sm" aria-label="Close">✕</button></div>
	<div class="os-side-body">${server('web', 'port 54010', isPointed, true)}${server('api', 'port 54012', false, true)}${server('worker', 'no port', false, false)}<div class="os-btns"><button type="button" class="btn sm">Restart</button><button type="button" class="btn sm ghost">Stop</button></div></div></aside></div>`;
// What was open before, at the left: Crew, while its session is not the big card.
const rail = () => small.matches ? '' : `<nav class="os-rail"><svg class="os-rail-line"><line x1="10" y1="20" x2="10" y2="92%"/></svg><div class="os-rail-entries"><button type="button" class="os-entry tone-good"><span class="os-entry-title">${dot('good')}<b>Crew</b></span><small class="os-entry-state tone-good">Idle</small><small class="os-entry-sub">store-front is ready, both repos run</small></button></div>
	<div class="os-lists os-rail-lists"><button type="button" class="os-pane-btn">Sessions</button><button type="button" class="os-pane-btn">All tasks</button></div></nav>`;

const key = (title, what) => `<div class="os-item"><div class="os-row">${dot('off')}<b class="os-grow">${title}</b><button type="button" class="btn sm">Add key</button></div><small class="c-dim">${what}</small></div>`;
const repo = (name, path, isPicked) => `<button type="button" class="sh-option ${isPicked ? 'picked' : ''}"><span class="k">${isPicked ? '✓' : ''}</span><span class="l"><b>${name}</b><span>${path}</span></span></button>`;

// at: the step it belongs to. now: what the row says of that step here, when not its own line.
const VIEWS = [
	{ at: 0, name: 'Get ready', draw: () => `<section class="os-card os-main">${head('Welcome to crew', 'hm-none', 'Two things before your first project')}<div class="os-list hm-list"><div class="hm-ready">
		<section class="os-group"><div class="os-lbl">Claude Code</div><div class="os-item"><div class="os-row">${dot('good')}<b class="os-grow">Installed and signed in</b></div><small class="c-dim">Every session here is a Claude Code session on your own account.</small></div></section>
		<section class="os-group"><div class="os-lbl">Voice · optional</div><div class="hm-rows">${key('Soniox', 'Hears you and speaks. Enough by itself for dictation.')}${key('Jev', 'Picks what your words do.')}${key('Anthropic', 'Fills in names and answers, and writes the news.')}</div></section>
		<div class="os-btns"><button type="button" class="btn primary hm-point" ${GO}>Skip, I'll type</button><span class="c-dim">Keys stay on this Mac. Settings has them later.</span></div></div></div></section>` },
	{ at: 1, name: 'Ask Crew', now: 'Send what is in the box to Crew', draw: () => crew({ tone: 'good', words: FIRST_ASK, stream: '<div class="os-crew-hello"><p>I set up your repos, workstreams, dev servers and machines, and keep them running. Say what you need in your own words. I ask before I remove anything.</p></div>' }) },
	{ at: 1, name: 'Pick your repos', now: 'Tick the repos you work on, then Send', draw: () => crew({ tone: 'needs', stream: said(FIRST_ASK) + ran('run crew add project --scan') + text('I found 9 repos.'),
		dock: `<section class="sheet question"><div class="sh-head"><i class="dot plain"></i><div class="sh-title">Which ones do you work on?</div></div><div class="sh-body sh-options">${repo('store-front', '~/Developer/store-front', true)}${repo('store-api', '~/Developer/store-api', true)}${repo('admin', '~/Developer/admin', false)}<button type="button" class="sh-option else"><span class="k">${PENCIL}</span><span class="l">Something else…</span></button></div><div class="sh-foot"><div class="sh-btns"><button type="button" class="btn primary hm-point" ${GO}>Send</button></div></div></section>` }) },
	{ at: 1, name: 'An install fails', onlyFailing: true, now: 'store-api needs an answer first', draw: () => crew({ tone: 'needs', stream: ADDED + FAILED + text('store-front is ready. store-api stopped: it needs a newer Python. I can install that version beside yours, which changes nothing else.'),
		dock: `<section class="sheet permission"><div class="sh-head"><i class="dot needs"></i><div class="sh-title">Run a command?<span class="sh-reason">Install Python 3.13 for store-api</span></div><div class="sh-meta"><span class="sh-tool">Bash</span></div></div><div class="sh-body"><pre class="sh-cmd"><span class="pr">$</span><span class="program">uv</span> python install 3.13</pre></div><div class="sh-foot"><span class="sh-say">Say “allow” or “deny”</span><div class="sh-btns"><button type="button" class="btn deny">Deny</button><button type="button" class="btn primary hm-point" ${GO}>Allow</button></div></div></section>` }) },
	{ at: 2, name: 'Open its session', draw: () => crew({ tone: 'running', stream: `${ADDED}${IS_QUIET ? FAILED + ran('run uv python install 3.13') : ''}${text('Your first workstream is ready to open. It has its own copy of both repos, so nothing here touches the ones you had.')}<button type="button" class="task-card hm-point" ${GO}>${dot('good')}<span class="task-card-text"><b>store-front</b><small>Ready to open · its dev servers are starting</small></span><span class="task-card-open">open ›</span></button>${ran('run crew dev start store-front/main')}${thinking('Starting web, api and worker', '40s')}` }) },
	{ at: 3, name: 'Ask it something', now: 'Send the question in the box, or write your own', draw: () => rail() + project({ words: CODE_ASK, stream: '<div class="os-crew-hello"><p>This is your store-front session: a Claude with its own copy of store-front and store-api. What you write goes straight to it.</p></div>' }) },
	{ at: 4, name: 'Open the dev servers', now: 'Say “dev servers”, or press the button', draw: () => rail() + project({ stream: ANSWER }, false, true) },
	{ at: 4, name: 'Open the app', now: 'Say “open the page”, or press the arrow beside web', draw: () => rail() + project({ stream: ANSWER }, true) + serversCard(true) },
	{ at: 5, name: 'Go home', draw: () => rail() + project({ stream: ANSWER }, true) + (small.matches ? '' : serversCard(false)) },
	{ at: 6, name: 'All set', draw: () => SCREENS.about() },
].filter((view) => !view.onlyFailing || IS_QUIET);
let view = VIEW;

// A card beside takes the rail's room on a tablet, as on the page.
sideOpen = () => (VIEWS[view].at >= 4 && VIEWS[view].name !== 'Open the dev servers' && VIEWS[view].at < 6 ? 'dev_servers' : '');

SCREENS.start = () => {
	const { at, now, draw: body } = VIEWS[view];
	const isDone = at >= START_STEPS.length;
	const steps = START_STEPS.map(([words, does], index) => `<button type="button" class="hm-step ${index < at ? 'is-done' : index === at ? 'is-now' : ''}" ${index === at ? GO : 'disabled'}><span class="k">${index < at ? '✓' : index + 1}</span><span><b>${words}</b><small>${index === at && now ? now : does}</small></span></button>`).join('');
	const row = `<section class="os-card hm-learn hm-start"><div class="hm-learn-head"><h3>${isDone ? 'Your first project is running' : 'Set up your first project'}</h3><span>${isDone ? small.matches ? '' : 'You can bring these steps back in Settings.' : `${at + 1} of ${START_STEPS.length}`}</span><button type="button" class="btn ghost sm" ${isDone ? GO : ''}>${isDone ? 'Close' : 'Skip setup'}</button></div>${isDone ? '' : `<div class="hm-steps">${steps}</div>`}</section>`;
	const bar = topBar(false).replace('class="os-brand"', at === 5 ? `class="os-brand hm-point" ${GO}` : 'class="os-brand"');
	const top = !small.matches && at >= 3 ? bar.replace(/<div class="os-lists[\s\S]*?<\/div>/, '') : bar;

	if (isDone) {
		return SCREENS.about(true).replace('<div class="os-body">', `<div class="os-body hm-with">${row}<div class="hm-cards">`) + '</div>';
	}

	return `${top}<div class="os-body hm-with">${row}<div class="hm-cards">${body()}</div></div>`;
};

// Both sizes move together: the page around them keeps the place.
document.addEventListener('click', (event) => {
	if (event.target.closest('[data-go]')) {
		parent.postMessage({ go: view + 1 }, '*');
	}
});
addEventListener('message', (event) => {
	if (event.source === parent && VIEWS[event.data?.view]) {
		view = event.data.view;
		draw();
	}
});
