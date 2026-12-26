// One screen of Chat, drawn with the page's own class names and styles, from one example state.
const TASKS = {
	done: [
		{ id: 'store-api#9', title: 'Retry failed refunds', where: 'store-api#9', line: 'Pull request open, checks pass' },
		{ id: 'admin#6', title: 'Export orders as CSV', where: 'admin#6', line: 'Works with 40,000 orders' },
	],
	working: [
		{ id: 'signals', title: 'signals', where: 'main session', line: 'Filling in the price history, 7 of 12 months' },
		{ id: 'store-front#14', title: 'Smaller product images', where: 'store-front#14', line: 'Writing the resize tests' },
		{ id: 'infra-ops', title: 'infra-ops', where: 'build-box', line: 'Renewing the staging certificates' },
	],
	ready: [
		{ id: 'checkout-api#3', title: 'Split out the tax rules', where: 'checkout-api#3', line: 'Not started' },
		{ id: 'admin#7', title: 'Audit log for refunds', where: 'admin#7', line: 'Not started' },
	],
};
// Oldest first, dev servers last, as the page's own Needs you list sorts them.
const NEEDS = [
	{ id: 'question', who: 'Empty cart page', where: 'store-front#12', age: '26 min', short: 'Which empty cart should ship?', kind: 'question', verb: 'Answer',
		then: { id: 'store-front#12', title: 'Empty cart page', where: 'store-front#12', line: 'Building the page you picked' } },
	{ id: 'push', who: 'store-api', where: 'main session', age: '4 min', short: 'Run git push origin rate-limits?', kind: 'permission', verb: 'Answer',
		then: { id: 'store-api', title: 'store-api', where: 'main session', line: 'Pushing the rate limits branch' } },
	{ id: 'server', who: 'checkout-api', where: 'dev server', age: '', short: 'worker died · exit 1', kind: 'dev server', verb: 'Fix',
		then: { id: 'checkout-api', title: 'checkout-api', where: 'main session', line: 'Finding out why the worker stopped' } },
];

// Commands the page has (say-examples.ts), in the order one leads to the next.
const STEPS = [
	['what needs me', 'Shows what waits on you'],
	['open store-front', 'Shows its conversation'],
	['dev servers', 'Opens them beside it'],
	['dictation, hello', 'Writes in the box. “cancel” drops it'],
	['stop listening', 'For a break. “listen” goes on'],
];
let step = 1;
let isLearning = true;

const answered = new Set(IS_QUIET ? NEEDS.map((need) => need.id) : []);
const small = matchMedia('(max-width: 600px), (max-height: 500px) and (pointer: coarse)');
const needs = () => NEEDS.filter((need) => !answered.has(need.id));
const working = () => [...NEEDS.filter((need) => answered.has(need.id)).map((need) => need.then), ...TASKS.working];
const dot = (tone) => `<span class="dot ${tone}"></span>`;
const thingsNeed = (n) => (n === 1 ? '1 thing needs you' : `${n} things need you`);

const GEAR = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/></svg>';
const VOICE = '<button type="button" class="os-voice voice-off" aria-label="Talk"><svg viewBox="0 0 24 24"><path d="M3 12h2M7 8v8M11 5v14M15 8v8M19 11v2"/></svg></button>';
const PENCIL = '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M10.5 3l2.5 2.5L6 12.5 3 13l.5-3z"/></svg>';
const OUT = '<svg viewBox="0 0 16 16"><path d="M9 3h4v4M13 3L7.5 8.5M11 9.5V13H3V5h3.5"/></svg>';

const topBar = (showsNeeds) => `<header class="os-top">
	<button type="button" class="os-brand" title="Home">crew <span>Chat</span></button>
	<div class="os-lists os-top-lists"><button type="button" class="os-pane-btn">Sessions</button><button type="button" class="os-pane-btn">All tasks</button></div>
	<span class="os-grow"></span>
	${small.matches ? '' : '<span class="os-usage">week 34% · 5h 12%</span>'}
	${showsNeeds && needs().length ? `<button type="button" class="btn needs sm">${dot('needs')}${small.matches ? needs().length : needs().length === 1 ? '1 needs you' : `${needs().length} need you`}</button>` : ''}
	${small.matches ? '' : '<button type="button" class="btn ghost sm os-back">← Back <span class="os-kbd">⌘Z</span></button>'}
	<button type="button" class="os-gear" aria-label="Settings">${GEAR}</button>
</header>`;

const voiceBar = (hint) => `<div class="os-dock"><div class="os-composer os-voice-bar">${VOICE}<span class="c-dim">${hint}</span></div></div>`;
const head = (title, tone, sub) => `<div class="os-card-head"><div class="os-head-text"><h2>${title} ${dot(tone)}</h2><p class="os-sub">${sub}</p></div></div>`;
const section = (label, body) => `<section class="os-group">${label ? `<div class="os-lbl">${label}</div>` : ''}${body}</section>`;

// A row of the big card, as Sessions and All tasks draw theirs.
const bigRow = ({ title, where, line }, tone, state, button, isFirst) => `<div class="os-list-row">${dot(tone)}
	<button type="button" class="os-row-text os-row-press"><b>${title}</b><small>${where} · ${line}</small></button>
	<span class="os-row-state tone-${tone}">${state}</span>
	<button type="button" class="btn sm ${isFirst ? 'primary' : ''}">${button}</button></div>`;
// A row of a side card.
const sideRow = ({ title, where, line }, tone) => `<button type="button" class="os-row-btn">${dot(tone)}<span class="os-row-text"><b>${title}</b><small>${where} · ${line}</small></span><span class="c-dim">›</span></button>`;

const who = (need) => `<div class="hm-who"><b>${need.who}</b><span>${need.where}${need.age ? ` · ${need.age}` : ''}</span><button type="button" class="btn ghost sm">Open</button></div>`;
const option = (id, key, label, more, extra = '') => `<button type="button" class="sh-option ${extra}" ${extra ? '' : `data-done="${id}"`}><span class="k">${key}</span><span class="l">${extra ? label : `<b>${label}</b><span>${more}</span>`}</span></button>`;
const ASKS = {
	question: () => `<section class="sheet question"><div class="sh-head"><i class="dot plain"></i><div class="sh-title">Which empty cart should ship?</div></div>
		<div class="sh-body sh-options">${option('question', 1, 'Suggested products', 'what sold most this week')}${option('question', 2, 'A plain message', 'with a link back to the shop')}${option('question', PENCIL, 'Something else…', '', 'else')}</div></section>`,
	push: () => `<section class="sheet permission"><div class="sh-head"><i class="dot needs"></i><div class="sh-title">Run a command?<span class="sh-reason">Push the rate limits branch</span></div><div class="sh-meta"><span class="sh-tool">Bash</span></div></div>
		<div class="sh-body"><pre class="sh-cmd"><span class="pr">$</span><span class="program">git</span> push origin rate-limits</pre></div>
		<div class="sh-foot"><span class="sh-say">Say “allow” or “deny”</span><div class="sh-btns"><button type="button" class="btn deny" data-done="push" data-line="Carrying on without the push">Deny</button><button type="button" class="btn" data-done="push">Always allow <code>git push</code></button><button type="button" class="btn primary" data-done="push">Allow</button></div></div></section>`,
	server: () => `<div class="os-item offer"><span>worker died: exit 1. Ask checkout-api to fix it?</span><div class="os-btns"><button type="button" class="btn sm danger" data-done="server">Fix worker</button><button type="button" class="btn sm ghost">Logs</button></div></div>`,
};

const rowsOf = (rows, tone, draw) => `<div class="hm-rows">${rows.map((row) => draw(row, tone)).join('')}</div>`;
const START = '<div class="os-side-foot hm-side-foot"><button type="button" class="btn sm">Start a session</button><button type="button" class="btn ghost sm">Ask Crew</button></div>';

const SCREENS = {
	// What waits on you, answered here; everything else beside it.
	turn() {
		const open = needs();
		const later = open.length
			? section('finished', rowsOf(TASKS.done, 'good', sideRow)) + section('working', rowsOf(working(), 'running', sideRow))
			: section(small.matches ? 'ready to start' : '', rowsOf(TASKS.ready, 'off', sideRow));
		const main = open.length
			? open.map((need) => `<section class="hm-ask">${who(need)}${ASKS[need.id]()}</section>`).join('')
			: section('finished', TASKS.done.map((row) => bigRow(row, 'good', 'Done', 'Review')).join('')) + section('working', working().map((row) => bigRow(row, 'running', 'Working', 'Open')).join(''));
		const title = open.length ? thingsNeed(open.length) : 'Nothing needs you';
		const sub = `${working().length} working · ${TASKS.done.length} finished`;
		const hint = small.matches ? (open.length ? 'Say “allow” or “open signals”' : 'Say “open signals”') : open.length ? 'Say “allow the push”, “suggested products” or “open signals”' : 'Say “open the refunds task” or “start the tax rules”';
		const card = `<section class="os-card os-main">${head(title, open.length ? 'needs' : 'good', sub)}<div class="os-list hm-list">${main}${small.matches ? `${later}<div class="os-list-end"><button class="os-list-more">Start a session</button><button class="os-list-more">Ask Crew</button></div>` : ''}</div>${voiceBar(hint)}</section>`;
		const side = small.matches ? '' : `<aside class="os-side"><div class="os-card-head"><h3>${open.length ? 'Meanwhile' : 'Ready to start'}</h3></div><div class="os-side-body">${later}</div>${START}</aside>`;

		return topBar(false) + `<div class="os-body">${card}${side}</div>`;
	},

	// Every workstream as a card: what it says now, its tasks, its running app.
	workstreams() {
		const isOpen = (id) => needs().some((need) => need.id === id);
		const task = (tone, title, state) => ({ tone, title, state });
		const list = [
			{ name: 'store-front', tone: isOpen('question') ? 'needs' : 'running', now: isOpen('question') ? 'Empty cart page asks: which empty cart should ship?' : 'Two tasks at work. The main session is free.', button: isOpen('question') && 'Answer',
				tasks: [isOpen('question') ? task('needs', 'Empty cart page', 'Needs you') : task('running', 'Empty cart page', 'Working'), task('running', 'Smaller product images', 'Working')], apps: ['web'] },
			{ name: 'store-api', tone: isOpen('push') ? 'needs' : 'running', now: isOpen('push') ? 'Asks to run git push origin rate-limits' : 'Pushing the rate limits branch', button: isOpen('push') && 'Answer', tasks: [task('good', 'Retry failed refunds', 'Done')], apps: ['api docs'] },
			{ name: 'checkout-api', tone: isOpen('server') ? 'ask' : 'running', now: isOpen('server') ? 'The worker died with exit 1. The api still runs.' : 'Finding out why the worker stopped', button: isOpen('server') && 'Fix worker', tasks: [task('off', 'Split out the tax rules', 'Not started')], apps: ['api docs'] },
			{ name: 'signals', tone: 'running', now: 'Filling in the price history, 7 of 12 months', tasks: [], apps: ['dashboard'] },
			{ name: 'infra-ops', tone: 'running', now: 'Renewing the staging certificates, on build-box', tasks: [], apps: [] },
			{ name: 'admin', tone: 'good', now: 'The CSV export works with 40,000 orders. Ready for you to look at.', tasks: [task('good', 'Export orders as CSV', 'Done'), task('off', 'Audit log for refunds', 'Not started')], apps: ['web'] },
		];
		const STATES = { needs: 'Needs you', running: 'Working', good: 'Idle', ask: 'Server down' };
		const card = (ws) => `<article class="hm-ws"><header>${dot(ws.tone)}<b>${ws.name}</b><small class="${ws.tone === 'ask' ? 'c-crit' : `tone-${ws.tone}`}">${STATES[ws.tone]}</small></header>
			<p class="hm-now">${ws.now}</p>
			${ws.tasks.length ? `<div class="hm-tasks">${ws.tasks.map((each) => `<button type="button">${dot(each.tone)}<b>${each.title}</b><small class="tone-${each.tone}">${each.state}</small></button>`).join('')}</div>` : ''}
			<footer>${ws.button ? `<button type="button" class="btn sm ${ws.tone === 'ask' ? 'danger' : 'primary'}">${ws.button}</button>` : ''}${ws.button === 'Answer' ? '' : '<button type="button" class="btn sm">Open</button>'}${ws.apps.map((app) => `<button type="button" class="btn ghost sm">${app} ${OUT}</button>`).join('')}</footer></article>`;
		const rank = { needs: 0, ask: 1, running: 2, good: 3 };
		const sorted = list.toSorted((a, b) => rank[a.tone] - rank[b.tone]);
		const hint = small.matches ? 'Say “open store-front”' : 'Say which to open: “open store-front”, or “open the store-front web page”';

		return topBar(true) + `<div class="os-body"><section class="os-card os-main">${head('Workstreams', needs().length ? 'needs' : 'off', needs().length ? `6 active · ${thingsNeed(needs().length)}` : '6 active · nothing needs you')}
			<div class="os-list hm-list"><div class="hm-grid">${sorted.map(card).join('')}</div><div class="os-list-end"><button class="os-list-more">Start a session</button><button class="os-list-more">New workstream</button><button class="os-list-more">Ask Crew</button></div></div>${voiceBar(hint)}</section></div>`;
	},

	// What crew is for, as things to press or say; what waits on you stays beside it, first on a phone.
	about(isNew = false) {
		// Each one is an action the page has (say-examples.ts, suggestions.ts).
		const CAN = [
			{ head: 'Start work', now: 'Each workstream has its own copy of your repos and its own Claude.', says: [['Start a session', 'On any of your machines'], ['new task: fix the cart totals', 'Another Claude does it beside the session']] },
			{ head: 'Follow it', now: 'Sessions work by themselves and turn blue when they need you.', says: [['what needs me', 'Opens what waits on you'], ['open store-front', 'Shows its conversation']] },
			{ head: 'Run your apps', now: 'crew starts the dev servers of each workstream and watches them.', says: [['dev servers', 'In a session: opens them beside it'], ['open the page', 'In a session: opens its app in a new tab']] },
			{ head: 'Set things up', now: 'Ask Crew in your own words. It asks before it removes anything.', says: [['Add another repo', 'Finds how it installs and runs'], ['Connect another machine', 'Its sessions show up here too']] },
		];
		const open = isNew ? [] : needs();
		const says = ([words, does]) => `<button type="button" class="os-row-btn"><span class="os-row-text"><b>${/^[A-Z]/.test(words) ? words : `“${words}”`}</b><small>${does}</small></span><span class="c-dim">›</span></button>`;
		const cards = `<div class="hm-grid hm-can">${CAN.map((each) => `<article class="hm-ws"><h3>${each.head}</h3><p class="hm-now">${each.now}</p><div class="hm-rows">${each.says.map(says).join('')}</div></article>`).join('')}</div>`;
		const waiting = open.map((need) => sideRow({ title: need.short, where: need.who, line: need.kind }, need.id === 'server' ? 'ask' : 'needs')).join('');
		const now = (open.length ? section('needs you', `<div class="hm-rows">${waiting}</div>`) : '') + (isNew ? section('your sessions', rowsOf([{ title: 'store-front', where: 'main session', line: 'web, api and worker are running' }], 'good', sideRow)) : section('finished', rowsOf(TASKS.done, 'good', sideRow)));
		const rest = isNew ? '' : section('working', rowsOf(working(), 'running', sideRow));
		const where = isNew ? '1 workstream on This Mac' : '6 workstreams on This Mac and build-box';
		const more = '<div class="os-list-end"><button class="os-list-more">Everything you can say</button><button class="os-list-more">Ask Crew</button></div>';
		const title = open.length ? thingsNeed(open.length) : 'Nothing needs you';
		const hint = small.matches ? 'Say “what needs me”' : 'Say “what needs me”, or “ask Crew to add the signals repo”';
		const top = small.matches ? head(title, open.length ? 'needs' : 'good', where) : head('What you can do', 'hm-none', `${where} · click, type or say it`);
		const body = small.matches ? now + section('what you can do', cards) + more : cards + more;
		const side = small.matches ? '' : `<aside class="os-side"><div class="os-card-head"><h3>${title}</h3></div><div class="os-side-body">${now}${rest}</div></aside>`;

		return topBar(false) + `<div class="os-body"><section class="os-card os-main">${top}<div class="os-list hm-list">${body}</div>${voiceBar(hint)}</section>${side}</div>`;
	},

	// What you can do, with what needs you beside it. Over them, until it is finished or closed, five things to say, each moving on once it was heard.
	learn() {
		const screen = SCREENS.about();

		if (!isLearning) {
			return screen;
		}

		const isDone = step >= STEPS.length;
		const close = '<button type="button" class="btn ghost sm" data-learn="close" aria-label="Close">✕</button>';
		const steps = STEPS.map(([words, does], at) => `<button type="button" class="hm-step ${at < step ? 'is-done' : at === step ? 'is-now' : ''}" ${at === step ? 'data-learn="next"' : 'disabled'}><span class="k">${at < step ? '✓' : at + 1}</span><span><b>“${words}”</b><small>${does}</small></span></button>`).join('');
		const row = `<section class="os-card hm-learn"><div class="hm-learn-head"><h3>${isDone ? 'That’s all you need' : 'Learn it by saying it'}</h3><span>${isDone ? 'The rest is under “Everything you can say”.' : `${step + 1} of ${STEPS.length}${small.matches ? '' : ' · nothing here changes your work'}`}</span>${close}</div>${isDone ? '' : `<div class="hm-steps">${steps}</div>`}</section>`;

		return screen.replace('<div class="os-body">', `<div class="os-body hm-with">${row}<div class="hm-cards">`) + '</div>';
	},

	// A sentence on where things stand, the message box, then one ranked list of next moves.
	next() {
		const open = needs();
		const moves = [
			...open.map((need) => ({ title: need.short, where: need.where === 'main session' || need.where === 'dev server' ? need.who : need.where, line: [need.kind, need.age].filter(Boolean).join(' · '), tone: need.id === 'server' ? 'ask' : 'needs', button: need.verb, done: need.id })),
			...TASKS.done.map((row) => ({ ...row, tone: 'good', button: 'Review' })),
			...TASKS.ready.slice(0, open.length ? 1 : 2).map((row) => ({ ...row, tone: 'off', button: 'Start' })),
		];
		const names = working().map((row) => row.title);
		const said = names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} more`] : names;
		const brief = `${open.length ? '' : 'Nothing needs you. '}${said.slice(0, -1).join(', ')} and ${said.at(-1)} are working on their own.`;
		const chips = '<div class="perm-wrap model-wrap"><button type="button" class="perm-chip model-chip">New task in store-front</button></div>';
		const composer = `<div class="os-composer-wrap"><div class="os-composer">${VOICE}<label class="os-box"><span class="sr-only">Message</span><textarea rows="1" placeholder="${small.matches ? 'Say or type what to do' : 'Say or type what to do next'}"></textarea></label>${small.matches ? '' : chips}<button type="button" class="btn primary os-send" aria-label="Send"><svg viewBox="0 0 24 24"><path d="M12 19V5M6 11l6-6 6 6"/></svg></button></div>${small.matches ? `<div class="os-chips">${chips}</div>` : ''}</div>`;

		return topBar(false) + `<div class="os-body"><section class="os-card os-main"><div class="os-list hm-list"><div class="hm-next">
			<div class="hm-brief"><h1>What next?</h1><p>${brief}</p></div>${composer}
			<section>${moves.map((move, at) => bigRow(move, move.tone, '', move.button, at === 0)).join('')}</section>
		</div></div></section></div>`;
	},
};

const draw = () => {
	document.getElementById('root').innerHTML = `<div class="os ${small.matches ? 'os-phone' : ''}" data-side="${sideOpen()}" data-talk="on">${SCREENS[SCREEN]()}</div>`;
};

let sideOpen = () => '';
{{start}}
draw();
small.addEventListener('change', draw);
document.addEventListener('click', (event) => {
	const learn = event.target.closest('[data-learn]')?.dataset.learn;

	if (learn) {
		step += 1;
		isLearning = learn !== 'close';
		draw();
	}

	const id = event.target.closest('[data-done]')?.dataset.done;

	if (id) {
		const { line } = event.target.closest('[data-done]').dataset;

		if (line) {
			NEEDS.find((need) => need.id === id).then.line = line;
		}

		answered.add(id);
		draw();
	}
});
