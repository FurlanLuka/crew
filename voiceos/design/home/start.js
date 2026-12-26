// The first run on the real page: a row of four steps over whatever is open, from signing in to the
// first project's own session, where it ends. Each view is the page as it is during that step.
// MODE: 0 the repo has a dev server, 1 it has none, 2 its install fails first.
const START_STEPS = [
	['Get ready', 'Claude Code, and voice if you want it'],
	['Add your first repo', 'Crew finds it and sets it up'],
	['Dev server', 'If your repo has one, crew runs it'],
	['Talk to Claude', 'In your project’s own session'],
];
const FIRST_ASK = 'Find the repos on this Mac and help me set up the first one';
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
const PICKED = said(FIRST_ASK) + ran('run crew add project --scan') + text('I found 9 repos. Which one do you want to start with?') + said('store-front')
	+ ran('run crew add workstream store-front/main store-front') + kept('Workstream: store-front/main');
const FAILED = ran('run crew check repo store-front --wait') + '<div class="line result c-crit">  ✕ store-front needs Node 22, this Mac has 20</div>';
const READY = () => PICKED + (MODE === 2 ? FAILED + ran('run fnm install 22') : ran('run crew check repo store-front --wait')) + text('store-front is installed. It works in its own copy, so nothing here touches the one you had.');
const answer = (n, label, more, isPointed) => `<button type="button" class="sh-option ${isPointed ? 'hm-point' : ''}" ${GO}><span class="k">${n}</span><span class="l"><b>${label}</b><span>${more}</span></span></button>`;
const other = (label) => `<button type="button" class="sh-option else"><span class="k">${PENCIL}</span><span class="l">${label}</span></button>`;
const question = (title, options) => `<section class="sheet question"><div class="sh-head"><i class="dot plain"></i><div class="sh-title">${title}</div></div><div class="sh-body sh-options">${options}</div></section>`;

// Where it ends: the project's own session, with the whole page around it again.
const rail = () => small.matches ? '' : `<nav class="os-rail"><svg class="os-rail-line"><line x1="10" y1="20" x2="10" y2="92%"/></svg><div class="os-rail-entries"><button type="button" class="os-entry tone-good"><span class="os-entry-title">${dot('good')}<b>Crew</b></span><small class="os-entry-state tone-good">Idle</small><small class="os-entry-sub">store-front is ready</small></button></div>
	<div class="os-lists os-rail-lists"><button type="button" class="os-pane-btn">Sessions</button><button type="button" class="os-pane-btn">All tasks</button></div></nav>`;
const SAY = '<svg viewBox="0 0 16 16"><path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z"/></svg>';
const project = () => session({
	title: 'store-front', tone: 'good', sub: `main session · This Mac${small.matches ? '' : ' · branch crew/store-front/main'}`,
	buttons: `${MODE === 1 ? '' : `<button type="button" class="os-pane-btn">${dot('good')} Dev servers</button>`}<button type="button" class="os-pane-btn">Tasks <span class="c-dim">0</span></button>${small.matches ? '' : '<button type="button" class="os-pane-btn">Tools</button>'}<button type="button" class="os-pane-btn">Agents</button>`,
	stream: `<div class="os-crew-hello"><p>This is Claude, working in its own copy of store-front. Ask about the code, or say what to change.</p><p>Does your project have more repos? Tell Crew, like “add store-api to store-front”.</p><section class="ask-crew"><div class="os-lbl">You could say</div>${['Explain how this repo is laid out', 'Run the tests and tell me what fails', 'Find something small to improve'].map((words) => `<button type="button" class="os-row-btn">${SAY}<span>${words}</span></button>`).join('')}</section></div>`,
});

const key = (title, what) => `<div class="os-item"><div class="os-row">${dot('off')}<b class="os-grow">${title}</b><button type="button" class="btn sm">Add key</button></div><small class="c-dim">${what}</small></div>`;
// at: the step it belongs to. now: what the row says of that step here, when not its own line.
const VIEWS = [
	{ at: 0, name: 'Get ready', draw: () => `<section class="os-card os-main">${head('Welcome to crew', 'hm-none', 'Two things before your first project')}<div class="os-list hm-list"><div class="hm-ready">
		<section class="os-group"><div class="os-lbl">Claude Code</div><div class="os-item"><div class="os-row">${dot('good')}<b class="os-grow">Installed and signed in</b></div><small class="c-dim">Every session here is a Claude Code session on your own account.</small></div></section>
		<section class="os-group"><div class="os-lbl">Voice · optional</div><div class="hm-rows">${key('Soniox', 'Hears you and speaks. Enough by itself for dictation.')}${key('Jev', 'Picks what your words do.')}${key('Anthropic', 'Fills in names and answers, and writes the news.')}</div></section>
		<div class="os-btns"><button type="button" class="btn primary hm-point" ${GO}>Skip, I'll type</button><span class="c-dim">Keys stay on this Mac. Settings has them later.</span></div></div></div></section>` },
	{ at: 1, name: 'Ask Crew', now: 'Send what is in the box to Crew', draw: () => crew({ tone: 'good', words: FIRST_ASK, stream: '<div class="os-crew-hello"><p>I set up your repos, workstreams, dev servers and machines, and keep them running. Say what you need in your own words. I ask before I remove anything.</p></div>' }) },
	{ at: 1, name: 'Pick a repo', now: 'Pick one for now. A project can hold several', draw: () => crew({ tone: 'needs', stream: said(FIRST_ASK) + ran('run crew add project --scan') + text('I found 9 repos. A project can hold several, like a shop and its API. Let’s set up one now, and you can add the others any time.'),
		dock: question('Which one do you want to start with?', answer(1, 'store-front', '~/Developer/store-front', true) + answer(2, 'store-api', '~/Developer/store-api') + answer(3, 'admin', '~/Developer/admin') + other('Something else…')) }) },
	{ at: 1, name: 'An install fails', mode: 2, now: 'store-front needs an answer first', draw: () => crew({ tone: 'needs', stream: PICKED + FAILED + text('It needs a newer Node. I can install that version beside yours, and your other projects keep the one they use.'),
		dock: `<section class="sheet permission"><div class="sh-head"><i class="dot needs"></i><div class="sh-title">Run a command?<span class="sh-reason">Install Node 22 for store-front</span></div><div class="sh-meta"><span class="sh-tool">Bash</span></div></div><div class="sh-body"><pre class="sh-cmd"><span class="pr">$</span><span class="program">fnm</span> install 22</pre></div><div class="sh-foot"><span class="sh-say">Say “allow” or “deny”</span><div class="sh-btns"><button type="button" class="btn deny">Deny</button><button type="button" class="btn primary hm-point" ${GO}>Allow</button></div></div></section>` }) },
	{ at: 2, name: 'Dev server', now: MODE === 1 ? 'None found. Skip it, or say how it starts' : 'Crew found one. Start it, or skip it', draw: () => crew({ tone: 'needs',
		stream: READY() + (MODE === 1
			? text('I found no dev server in it. That is fine, plenty of repos have none. If you add one later, tell me how it starts, like “store-front runs with npm run dev”.')
			: text('It has a dev server, <b>npm run dev</b>. I can start it with this project and tell you if it stops. To add another later, tell me how it starts.')),
		dock: MODE === 1
			? question('Does store-front have a dev server?', answer(1, 'No, go on', 'you can add one any time', true) + other('Yes, it starts with…'))
			: question('Run its dev server?', answer(1, 'Yes, start it', 'npm run dev', true) + answer(2, 'Not now', 'you can start it any time') + other('It starts another way…')) }) },
	{ at: 4, name: 'Talk to Claude', draw: () => rail() + project() },
].filter((view) => view.mode === undefined || view.mode === MODE);
let view = VIEW;
let isClosed = false;

SCREENS.start = () => {
	const { at, now, draw: body } = VIEWS[view];
	const isDone = at >= START_STEPS.length;
	const steps = START_STEPS.map(([words, does], index) => `<button type="button" class="hm-step ${index < at ? 'is-done' : index === at ? 'is-now' : ''}" ${index === at ? GO : 'disabled'}><span class="k">${index < at ? '✓' : index + 1}</span><span><b>${words}</b><small>${index === at && now ? now : does}</small></span></button>`).join('');
	const row = `<section class="os-card hm-learn hm-start"><div class="hm-learn-head"><h3>${isDone ? 'You’re all set' : 'Set up your first project'}</h3><span>${isDone ? (small.matches ? '' : 'You can now talk to Claude about store-front. Press crew, at the top left, for home.') : `${at + 1} of ${START_STEPS.length}`}</span><button type="button" class="btn ghost sm" ${isDone ? 'data-close' : ''}>${isDone ? 'Close' : 'Skip setup'}</button></div>${isDone ? (small.matches ? '<p class="os-sub hm-done">You can now talk to Claude about store-front. Press crew, at the top left, for home.</p>' : '') : `<div class="hm-steps">${steps}</div>`}</section>`;
	// Nothing leads away while it runs: the wordmark alone, and Skip setup. The whole bar comes at the end.
	const bar = topBar(false);
	const top = !isDone ? '<header class="os-top"><button type="button" class="os-brand" disabled>crew <span>Chat</span></button></header>' : small.matches ? bar : bar.replace(/<div class="os-lists[\s\S]*?<\/div>/, '');

	if (isDone && isClosed) {
		return `${top}<div class="os-body">${body()}</div>`;
	}

	return `${top}<div class="os-body hm-with">${row}<div class="hm-cards">${body()}</div></div>`;
};

// Both sizes move together: the page around them keeps the place.
document.addEventListener('click', (event) => {
	if (event.target.closest('[data-close]')) {
		isClosed = true;
		draw();
	}

	if (event.target.closest('[data-go]')) {
		parent.postMessage({ go: view + 1 }, '*');
	}
});
addEventListener('message', (event) => {
	if (event.source === parent && VIEWS[event.data?.view]) {
		view = event.data.view;
		isClosed = false;
		draw();
	}
});
