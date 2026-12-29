// The screenshots in docs/images/chat/, crew/, tutorials/ and site/ (the front page), rendered from the real page
// and a made-up state: the demo store (store-front and store-api) on this Mac and a build box,
// and for site/ a web shop of three repos.
//
// Rerun after a UI change that the docs show: `bun run
// docs:screenshots` from voiceos/. The state goes through the real reducer, the page is the real
// bundle behind the real gateway on a random localhost port, crew is the fake the UI tests use
// (crew's own JSON shapes, from voiceos/testdata/, with the store seeded over them), and Chromium is Playwright's. Nothing reads or
// writes ~/.crew, no session, key or API is involved, and nothing leaves the machine: the page uses
// the system font.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import type { RunSetupCommand } from '../src/crew/api.js';
import index from '../src/web/index.html';
import { listAllowedOrigins } from '../src/gateway/auth.js';
import { startGateway, type Gateway } from '../src/gateway/server.js';
import { configureLog } from '../src/log.js';
import { LOCAL_MACHINE, SETUP_REF } from '../src/shared/machine-ref.js';
import type { FirstRunState, Input, PendingAsk, State } from '../src/shared/protocol.js';
import type { TaskInfo } from '../src/shared/tasks.js';
import { createInitialState, reduce } from '../src/state/reducer.js';
import { Store } from '../src/state/store.js';
import type { CrewProject } from '../src/web/crew/types.js';
import { createFakeCrew, type FakeCrew } from '../test/support/fake-crew.js';
import { createScriptedOs, NO_KEYS } from '../test/support/scripted-os.js';

const IMAGES_DIR = join(import.meta.dir, '..', '..', 'docs', 'images');
const TOKEN = 'd'.repeat(64);
const VIEWPORT = { width: 1440, height: 900 };
// A page that opens this narrow is a phone, shot at the phone's own density.
const PHONE = { width: 390, height: 844 };
const PHONE_AGENTS = {
	iphone:
		'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
	android:
		'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
} as const;
// This Mac's worktrees, and the build box's: a tile shows its machine's own kind of path.
const LOCAL_HOME = '/Users/dev';
const REMOTE_HOME = '/home/dev';
const REMOTE = 'store-vm';
const MODEL = 'claude-opus-5-5[1m]';

// The demo store a video shows: a React storefront and the FastAPI service behind it, one workspace
// with two worktrees on this Mac and one on the build box.
const STORE_FRONT_REMOTE = 'git@github.com:FurlanLuka/store-front.git';
const STORE_API_REMOTE = 'git@github.com:FurlanLuka/store-api.git';
// What crew detects from each repo's lockfiles: its runner's install steps.
const DETECTED_STEPS: Record<string, string[]> = {
	'store-front': ['mise install', 'npm ci'],
	'store-api': ['mise install', 'uv sync'],
};
// The ports crew gave each worktree's servers: web, api (the worker listens on none).
const PORTS: Record<string, { web: number; api: number }> = {
	'store/main': { web: 54010, api: 54012 },
	'store/wrk1': { web: 54030, api: 54032 },
};
const LOCAL_WORKTREES = ['main', 'wrk1'];

const demoProjects = (home: string): CrewProject[] => [
	{
		name: 'store-front',
		path: `${home}/.crew/projects/store-front`,
		dev_servers: [{ name: 'web', port: 5173, command: 'npm run dev' }],
		bindings: [{ var: 'VITE_API_URL', value: '{{store-api/api}}' }],
		remote: STORE_FRONT_REMOTE,
	},
	{
		name: 'store-api',
		path: `${home}/.crew/projects/store-api`,
		dev_servers: [
			{
				name: 'api',
				port: 8000,
				command: 'uv run uvicorn app.main:app --reload --port $PORT',
			},
			{ name: 'worker', command: 'uv run python -m app.worker' },
		],
		bindings: [{ var: 'CORS_ORIGIN', value: '{{store-front}}' }],
		env_cmd: 'scripts/get-env.sh',
		remote: STORE_API_REMOTE,
	},
];

// A template over the store's two projects, expanded the way crew does for one worktree.
const expand = (template: string, ref: string): string | null => {
	const ports = PORTS[ref];

	if (!ports) {
		return null;
	}

	const portOf = (target: string): number | null =>
		target === 'store-front' || target === 'store-front/web'
			? ports.web
			: target === 'store-api' || target === 'store-api/api'
				? ports.api
				: null;
	let isResolved = true;
	const value = template.replace(/\{\{\s*([^}\s]+?)(\.host|\.port)?\s*\}\}/g, (_, target, part) => {
		const port = portOf(target);

		if (port === null) {
			isResolved = false;

			return '';
		}

		return part === '.port'
			? String(port)
			: part === '.host'
				? `localhost:${port}`
				: `http://localhost:${port}`;
	});

	return isResolved ? value : null;
};

const BINDING_OF: Record<string, { var: string; value: string }> = {
	'store-front': { var: 'VITE_API_URL', value: '{{store-api/api}}' },
	'store-api': { var: 'CORS_ORIGIN', value: '{{store-front}}' },
};

const previewsFor = (value: string) =>
	Object.keys(PORTS).map((ref) => ({
		ref,
		value: expand(value, ref) ?? '',
		resolved: expand(value, ref) !== null,
		running: ref === 'store/main',
	}));

const SETUP_LOG: Record<string, string[]> = {
	'store-front': [
		'▸ checkout',
		'✓ checkout 0.8s',
		'▸ mise install',
		'node 24.21.0 already installed',
		'✓ mise install 0.4s',
		'▸ npm ci',
		'added 312 packages, and audited 313 packages in 9s',
		'✓ npm ci 9.2s',
		'▸ smoke web',
		'✓ smoke web 1.6s',
	],
	'store-api': [
		'▸ checkout',
		'✓ checkout 0.7s',
		'▸ mise install',
		'python 3.13.5 already installed',
		'✓ mise install 0.3s',
		'▸ uv sync',
		'Installed 41 packages in 212ms',
		'✓ uv sync 3.1s',
		'▸ env: scripts/get-env.sh',
		'wrote .env (7 values)',
		'✓ env: scripts/get-env.sh 1.2s',
		'▸ smoke api',
		'✓ smoke api 2.4s',
		'▸ smoke worker',
		'✓ smoke worker 4.0s',
	],
};

// Every shot but a first run: crew holds the store, on this Mac and on the build box.
const demoCrew = (crew: FakeCrew): void => {
	for (const [id, machine] of Object.entries(crew.machines)) {
		const isLocal = id === LOCAL_MACHINE;
		const home = isLocal ? LOCAL_HOME : REMOTE_HOME;
		const names = isLocal ? LOCAL_WORKTREES : ['main'];

		machine.projects = demoProjects(home);
		machine.workspaces = [
			{
				name: 'store',
				projects: [
					{ name: 'store-front', mode: 'worktree' },
					{ name: 'store-api', mode: 'worktree' },
				],
				worktrees: [...names],
			},
		];
		machine.worktrees = names.map((name) => ({
			ref: `store/${name}`,
			repos: [
				{ name: 'store-front', mode: 'worktree' },
				{ name: 'store-api', mode: 'worktree' },
			],
			devRunning: name === 'main',
			sizeBytes: name === 'main' ? 1_503_238_553 : 912_261_120,
			overrides: {},
			issues: [],
			run: null,
		}));
		machine.checks = {};
		machine.scan = [
			{
				name: 'store-front',
				path: `${home}/code/store-front`,
				remote: STORE_FRONT_REMOTE,
				known: true,
			},
			{ name: 'store-api', path: `${home}/code/store-api`, remote: STORE_API_REMOTE, known: true },
		];
		machine.cleanDryRun = [
			{ kind: 'setup', path: `${home}/.crew/setup/store--wrk2`, removed: false },
			{ kind: 'logs', path: `${home}/.crew/logs/store--wrk2`, removed: false },
			{ kind: 'trash', path: `${home}/.crew/trash`, removed: false },
		];
		machine.voiceMachines = isLocal
			? [{ id: REMOTE, host: `dev@${REMOTE}`, name: 'Build box', status: 'connected' }]
			: [];
		machine.chats = isLocal ? machine.chats : [];
		machine.installSteps = DETECTED_STEPS;
		machine.worktreesDir = `${home}/.crew/workspaces`;
	}

	const servers = (ref: string) => {
		const ports = PORTS[ref] ?? { web: 0, api: 0 };

		return [
			{
				worktree: ref,
				project: 'store-front',
				server_name: 'web',
				external_port: 5173,
				url: `http://localhost:${ports.web}`,
			},
			{
				worktree: ref,
				project: 'store-api',
				server_name: 'api',
				external_port: 8000,
				url: `http://localhost:${ports.api}`,
			},
			{ worktree: ref, project: 'store-api', server_name: 'worker', external_port: 0, url: '' },
		];
	};

	crew.setAnswer('dev_status', (command: { ref?: string }) =>
		servers('store/main').filter((row) => !command.ref || row.worktree === command.ref),
	);
	crew.setAnswer('dev_check', (command: { ref: string }) => {
		const ports = PORTS[command.ref] ?? { web: 0, api: 0 };

		return [
			{
				project: 'store-front',
				server: 'web',
				port: ports.web,
				alive: true,
				listening: true,
				referenced: true,
				took_ms: 1600,
			},
			{
				project: 'store-api',
				server: 'api',
				port: ports.api,
				alive: true,
				listening: true,
				referenced: true,
				took_ms: 2400,
			},
			{
				project: 'store-api',
				server: 'worker',
				port: 0,
				alive: true,
				listening: false,
				referenced: false,
				took_ms: 4000,
			},
		];
	});
	crew.setAnswer('env', (command: { ref: string; project: string }) => {
		const binding = BINDING_OF[command.project];
		const overrides =
			crew.machines[LOCAL_MACHINE]?.worktrees.find((row) => row.ref === command.ref)?.overrides ??
			{};

		if (!binding) {
			return [];
		}

		// A value set for this worktree wins over the project's binding, as crew resolves it.
		const pinned = overrides[`${command.project}.${binding.var}`] ?? overrides[binding.var];

		return [
			pinned === undefined
				? {
						var: binding.var,
						server: '',
						value: expand(binding.value, command.ref) ?? '',
						source: 'binding',
						detail: binding.value,
					}
				: {
						var: binding.var,
						server: '',
						value: pinned,
						source: 'override',
						detail: 'worktree override',
					},
		];
	});
	crew.setAnswer('ls_bindings', (command: { project: string }) => {
		const binding = BINDING_OF[command.project];

		return binding
			? [{ ...binding, server: '', result: expand(binding.value, 'store/main') ?? '' }]
			: [];
	});
	crew.setAnswer('ls_bindings_preview', (command: { project: string }) => {
		const binding = BINDING_OF[command.project];

		return binding ? [{ ...binding, server: '', previews: previewsFor(binding.value) }] : [];
	});
	crew.setAnswer('add_binding_scan', (command: { project: string }) =>
		command.project === 'store-front'
			? [
					{
						var: 'VITE_API_URL',
						value: 'http://localhost:8000',
						port: 8000,
						template: '{{store-api/api}}',
						status: 'already bound',
					},
				]
			: [
					{
						var: 'CORS_ORIGIN',
						value: 'http://localhost:5173',
						port: 5173,
						template: '{{store-front}}',
						status: 'already bound',
					},
				],
	);
	crew.setAnswer(
		'add_binding_dry_run',
		(command: { var: string; value: string; server?: string }) => ({
			var: command.var,
			server: command.server ?? '',
			value: command.value,
			previews: previewsFor(command.value),
		}),
	);
	crew.setAnswer('setup_logs', (command: { ref: string; project: string; server?: string }) => ({
		ref: command.ref,
		project: command.project,
		...(command.server ? { server: command.server } : {}),
		lines: command.server
			? [`${command.server} started by the runner`, `${command.server} listening`]
			: (SETUP_LOG[command.project] ?? []),
	}));
	crew.setAnswer('rm_worktree_dry_run', {
		checkouts: ['store-front', 'store-api'].map((project, index) => ({
			ref: 'store/wrk1',
			project,
			path: `${LOCAL_HOME}/.crew/workspaces/store/wrk1/${project}`,
			direct: false,
			missing: false,
			uncommitted: index === 0 ? 3 : 0,
			commits: index === 0 ? 2 : 1,
			size_bytes: index === 0 ? 524_288_000 : 209_715_200,
		})),
		last: false,
	});
	crew.setAnswer('rm_workspace_project_dry_run', {
		checkouts: LOCAL_WORKTREES.map((name, index) => ({
			ref: `store/${name}`,
			project: 'store-api',
			path: `${LOCAL_HOME}/.crew/workspaces/store/${name}/store-api`,
			direct: false,
			missing: false,
			uncommitted: index === 0 ? 1 : 0,
			commits: 0,
			size_bytes: 209_715_200,
		})),
		last: false,
	});
	// Every machine runs the current crew: the main keeps its remotes on its own release.
	crew.setAnswer('update_check', {
		current: '6.10.0',
		latest: '6.10.0',
		available: false,
		dev: false,
		line: 'crew v6.10.0 — up to date',
	});
	// This Mac's own addresses: no proxy domain set, so the proxy follows its IP (nip.io).
	crew.setAnswer('config_show', {
		server_ip: '192.168.1.20',
		ssh_host: 'dev-mac',
		proxy_port: 80,
		proxy_https_port: 0,
		domain: '',
	});
	crew.setAnswer('discord_status', {
		set_up: true,
		token: true,
		config: {
			guild: '155',
			channel: '226',
			channel_name: 'Voice OS',
			guild_name: 'Store team',
			owner: '99',
			text_channel: '1001',
			text_channel_name: 'general',
		},
		live: { connected: true, owner_in_channel: true, error: '', at: new Date().toISOString() },
	});
};

// The page is served a fixed state: every tab that connects gets this snapshot, and nothing changes it.
// Not a real Store fed by dispatch: its clock stamps every input "now", while a shot needs each input
// backdated (play), and one gateway serves every shot, so each swaps in its own freshly played state.
class SnapshotStore extends Store {
	snapshot: State = createInitialState();

	override get state(): State {
		return this.snapshot;
	}
}

interface Step {
	input: Input;
	secondsAgo: number;
}

// Inputs in the order they happened, each stamped that many seconds before the shot.
const play = (steps: Step[], start = createInitialState()): State => {
	let state = start;

	for (const { input, secondsAgo } of steps) {
		const seq = state.seq + 1;
		const at = Date.now() - secondsAgo * 1000;

		state = reduce(state, { seq, at, id: `i${seq}`, input }).state;
	}

	return state;
};

// A timeline builder: each call is one input, `at` seconds ago.
const timeline = () => {
	const steps: Step[] = [];

	const at = (secondsAgo: number, ...inputs: Input[]) => {
		for (const input of inputs) {
			steps.push({ input, secondsAgo });
		}
	};

	return { steps, at };
};

// isPinned is the setup flag on the wire; the name predates the active set.
const worktree = (ref: string, label = ref, isSetup = false) => {
	const isRemote = ref.includes(':');
	const local = isRemote ? (ref.split(':')[1] ?? ref) : ref;
	const home = isRemote ? REMOTE_HOME : LOCAL_HOME;

	return {
		ref,
		label,
		branch: isSetup ? '' : `crew/${local}`,
		cwd: isSetup ? home : `${home}/.crew/workspaces/${local}`,
		dirs: [],
		isPinned: isSetup,
	};
};

const MAIN = 'store/main';
const WRK1 = 'store/wrk1';
const REMOTE_MAIN = `${REMOTE}:store/main`;

const QUEUE_QUESTION: PendingAsk = {
	id: 'ask-queue',
	ref: WRK1,
	at: Date.now() - 60_000,
	kind: 'question',
	input: {},
	questions: [
		{
			question: 'Where should the worker pick up the order emails from?',
			multiSelect: false,
			options: [
				{
					label: 'A Redis queue',
					description: 'The worker blocks on a list; needs Redis in every worktree',
				},
				{
					label: 'A jobs table in Postgres',
					description: 'No new service; the worker polls it every second',
				},
				{
					label: 'Send them inline for now',
					description: 'From the order request; move them to the worker later',
				},
			],
		},
	],
};

// What Crew's Claude ran, and what came back.
const crewRan = (command: string, result: string): Input[] => [
	{ type: 'tool', ref: SETUP_REF, name: 'Bash', summary: `run ${command}` },
	{ type: 'tool_result', ref: SETUP_REF, ok: true, summary: result },
];

const crewMadeTheStore = (): Input[] => [
	{
		type: 'send',
		ref: SETUP_REF,
		text: 'Add store-front and store-api, work out how they run, and make store/main with both',
	},
	{ type: 'turn_started', ref: SETUP_REF },
	...crewRan(`crew add repo store-front ${STORE_FRONT_REMOTE}`, 'Added repo store-front'),
	...crewRan(`crew add repo store-api ${STORE_API_REMOTE}`, 'Added repo store-api'),
	{ type: 'tool', ref: SETUP_REF, name: 'Read', summary: 'read store-front/package.json' },
	...crewRan(
		'crew dev add store-front --name=web --cmd="npm run dev" --port=5173',
		"Added dev server 'web'",
	),
	...crewRan(
		"crew add binding store-front VITE_API_URL '{{store-api/api}}'",
		'Added binding VITE_API_URL',
	),
	...crewRan('crew add workstream store/main store-front store-api', 'Created store/main'),
	{
		type: 'assistant_text',
		ref: SETUP_REF,
		text: '<spoken>The store is set up and running, both repos wired to each other.</spoken>\n\nAdded **store-front** and **store-api** and wired them both ways. `store/main` is set up: web answers on :54010, api on :54012, and the worker runs beside it.',
	},
	{ type: 'turn_ended', ref: SETUP_REF, costUsd: 0.18, text: '' },
];

// The same, on the build box: its crew, run from this Mac.
const crewSetUpTheBox = (): Input[] => {
	const there = `crew server machines run ${REMOTE} --`;

	return [
		{ type: 'send', ref: SETUP_REF, text: 'Set up the store on Build box and start main' },
		{ type: 'turn_started', ref: SETUP_REF },
		...crewRan(`${there} add repo store-front ${STORE_FRONT_REMOTE}`, 'Added repo store-front'),
		...crewRan(`${there} add repo store-api ${STORE_API_REMOTE}`, 'Added repo store-api'),
		...crewRan(
			`${there} add workstream store/main store-front store-api --wait`,
			'store/main ready',
		),
		...crewRan(`${there} dev start store/main`, 'Started store/main'),
		{
			type: 'assistant_text',
			ref: SETUP_REF,
			text: '<spoken>The store runs on Build box now.</spoken>\n\n`store/main` has web on :54010, api on :54012 and the worker beside them. `scripts/get-env.sh` wrote its .env.',
		},
		{ type: 'turn_ended', ref: SETUP_REF, costUsd: 0.14, text: '' },
	];
};

interface WorldOptions {
	// Nothing said to Crew yet: what it is for, and what to say.
	isCrewNew?: boolean;
	// store/wrk1 asks through the ask dock mid-turn, instead of in words at the end of it.
	isWrk1Asking?: boolean;
	// store/wrk1 finished its emails instead of asking about them.
	isWrk1Done?: boolean;
}

const devServers = (ref: string, web: number, api: number): Input => ({
	type: 'dev_servers',
	ref,
	isSettled: true,
	servers: [
		{ name: 'web', port: web, url: `http://localhost:${web}`, state: 'running', detail: null },
		{ name: 'api', port: api, url: `http://localhost:${api}`, state: 'running', detail: null },
		{ name: 'worker', port: 0, url: null, state: 'running', detail: null },
	],
});

// The store on this Mac (main and wrk1), the build box's main, and Crew.
const buildWorld = ({
	isCrewNew = false,
	isWrk1Asking = false,
	isWrk1Done = false,
}: WorldOptions = {}): State => {
	const { steps, at } = timeline();

	at(
		3600,
		{ type: 'machines', machines: [{ id: REMOTE, host: `dev@${REMOTE}`, name: 'Build box' }] },
		{
			type: 'worktrees',
			worktrees: [
				worktree(SETUP_REF, 'Setup', true),
				worktree(MAIN),
				worktree(WRK1),
				worktree(REMOTE_MAIN, 'store/main'),
			],
		},
		{ type: 'machine_resynced', id: REMOTE, inputs: [] },
		{ type: 'limits', limits: { sevenDay: 34, fiveHour: 12, resetsAt: null } },
		{ type: 'active_loaded', refs: [MAIN, WRK1, REMOTE_MAIN] },
	);

	for (const ref of [SETUP_REF, MAIN, WRK1, REMOTE_MAIN]) {
		at(3500, { type: 'session_started', ref }, { type: 'session_model', ref, model: MODEL });
	}

	// How full each session's context is: the composer's meter.
	for (const [ref, used] of [
		[SETUP_REF, 61_000],
		[MAIN, 412_000],
		[WRK1, 188_000],
		[REMOTE_MAIN, 296_000],
	] as const) {
		at(3450, { type: 'context_usage', ref, used, max: 1_000_000 });
	}

	// What earlier turns cost, so a running session's cost is not $0.00.
	for (const [ref, costUsd] of [
		[MAIN, 0.64],
		[WRK1, 0.12],
		[REMOTE_MAIN, 0.51],
	] as const) {
		at(3400, { type: 'turn_ended', ref, costUsd, text: '' });
	}

	// Crew: added the two repos and made store/main, then went quiet.
	if (!isCrewNew) {
		at(3000, ...crewMadeTheStore());
	}

	// store/main: building the search box, mid-turn.
	at(
		420,
		{
			type: 'send',
			ref: MAIN,
			text: 'Add a search box to the catalog that filters products as you type',
		},
		{ type: 'turn_started', ref: MAIN },
		{
			type: 'assistant_text',
			ref: MAIN,
			text: "I'll put the search box in the catalog header and filter on the client first: the product list is already loaded there.",
		},
		{
			type: 'tool',
			ref: MAIN,
			name: 'Read',
			summary: 'read store-front/src/catalog/CatalogPage.tsx',
		},
		{ type: 'tool', ref: MAIN, name: 'Grep', summary: 'search for useProducts' },
		{
			type: 'tool',
			ref: MAIN,
			name: 'Edit',
			summary: 'edit store-front/src/catalog/CatalogPage.tsx',
		},
		{
			type: 'diff',
			ref: MAIN,
			filePath: 'store-front/src/catalog/CatalogPage.tsx',
			lines: [
				'@@ -18,7 +18,13 @@ export const CatalogPage = () => {',
				'   const { products } = useProducts();',
				'-  const shown = products;',
				"+  const [query, setQuery] = useState('');",
				'+  const shown = filterProducts(products, query);',
				' ',
				'   return (',
				'     <Page title="Catalog">',
				'+      <SearchBox value={query} onChange={setQuery} />',
			],
		},
		{
			type: 'tool',
			ref: MAIN,
			name: 'Write',
			summary: 'write store-front/src/catalog/filter-products.ts',
		},
		{ type: 'tool', ref: MAIN, name: 'Bash', summary: 'run npm test -- catalog' },
		{ type: 'tool_result', ref: MAIN, ok: true, summary: '14 pass' },
		{
			type: 'assistant_text',
			ref: MAIN,
			text: 'Search works in the tests: **14 pass**, including matches by category and a query with no results.',
		},
		devServers(MAIN, 54010, 54012),
	);
	at(
		40,
		{
			type: 'tool',
			ref: MAIN,
			name: 'Bash',
			summary: 'run npx playwright screenshot localhost:54010/catalog?q=mug',
		},
		{
			type: 'text_delta',
			ref: MAIN,
			text: 'Trying it in the browser: typing “mug” leaves the two mugs and the',
		},
	);

	// store/wrk1: the worker sends the order confirmation emails.
	at(
		900,
		{
			type: 'send',
			ref: WRK1,
			text: 'Send the order confirmation emails from the worker instead of the request',
		},
		{ type: 'turn_started', ref: WRK1 },
		{ type: 'tool', ref: WRK1, name: 'Read', summary: 'read store-api/app/orders/routes.py' },
		{ type: 'tool', ref: WRK1, name: 'Grep', summary: 'search for send_email' },
		{ type: 'tool', ref: WRK1, name: 'Edit', summary: 'edit store-api/app/worker.py' },
	);

	if (isWrk1Done) {
		at(
			700,
			{ type: 'tool', ref: WRK1, name: 'Bash', summary: 'run uv run pytest tests/orders' },
			{ type: 'tool_result', ref: WRK1, ok: true, summary: '23 passed' },
			{
				type: 'assistant_text',
				ref: WRK1,
				text: 'The order request now queues the email and the worker sends it, with three retries. **23 pass**.',
			},
			{ type: 'turn_ended', ref: WRK1, costUsd: 0.21, text: '' },
		);
	} else if (isWrk1Asking) {
		at(
			60,
			{
				type: 'assistant_text',
				ref: WRK1,
				text: 'The worker has a send_order_email job now. One decision before I take it out of the request:',
			},
			{ type: 'ask_opened', ask: QUEUE_QUESTION },
		);
	} else {
		at(
			900,
			{
				type: 'assistant_text',
				ref: WRK1,
				text: 'The worker has a send_order_email job now. Before I take it out of the request: should the worker pick the emails up from a **Redis queue**, or poll a **jobs table** in Postgres?',
			},
			// Its final message asks in its own line: what the page shows as needing the developer.
			{
				type: 'turn_ended',
				ref: WRK1,
				costUsd: 0.21,
				text: '<spoken asks>A Redis queue for the order emails, or a jobs table?</spoken>',
			},
		);
	}

	at(800, devServers(WRK1, 54030, 54032));

	// Build box: its store/main is moving the product images to the CDN.
	at(
		600,
		{
			type: 'send',
			ref: REMOTE_MAIN,
			text: 'Serve the product images from the CDN and keep local ones as the fallback',
		},
		{ type: 'turn_started', ref: REMOTE_MAIN },
		{
			type: 'assistant_text',
			ref: REMOTE_MAIN,
			text: 'The images are loaded in three places. I will route them through one `imageUrl()` helper so the CDN switch is a single change.',
		},
		{ type: 'tool', ref: REMOTE_MAIN, name: 'Grep', summary: 'search for /images/products' },
		{
			type: 'tool',
			ref: REMOTE_MAIN,
			name: 'Write',
			summary: 'write store-front/src/media/image-url.ts',
		},
		{
			type: 'tool',
			ref: REMOTE_MAIN,
			name: 'Edit',
			summary: 'edit store-front/src/catalog/ProductCard.tsx',
		},
		{
			type: 'tool',
			ref: REMOTE_MAIN,
			name: 'Edit',
			summary: 'edit store-front/src/cart/CartLine.tsx',
		},
		{ type: 'tool', ref: REMOTE_MAIN, name: 'Bash', summary: 'run npm test -- media' },
		{
			type: 'assistant_text',
			ref: REMOTE_MAIN,
			text: 'Product cards and cart lines use the helper now; **9 pass**. The order confirmation email is the last place that builds its own image links.',
		},
		{
			type: 'tool',
			ref: REMOTE_MAIN,
			name: 'Read',
			summary: 'read store-api/app/emails/order_confirmation.html',
		},
		devServers(REMOTE_MAIN, 54010, 54012),
	);

	return play(steps);
};

type ShotDir = 'chat' | 'crew' | 'tutorials' | 'site';

interface Shot {
	// Where it is written under docs/images: chat/<name>.png unless set.
	name: string;
	dir?: ShotDir;
	// The page's address; Chat's Sessions when not set.
	path?: string;
	// What crew answers: the demo store (default), or nothing yet (a new Mac).
	crew?: 'demo' | 'empty';
	// How far the first run is here; over when left out.
	firstRun?: FirstRunState;
	// How long a setup runner takes in this shot's crew.
	runMs?: number;
	viewport?: { width: number; height: number };
	// Twice the pixels: a picture the site shows near its own size.
	isSharp?: boolean;
	world?: WorldOptions;
	// What happens after the shared world, before the shot.
	stage?: (world: State) => State;
	// Opened from a phone's link, not yet on the home screen: the install guide, as this phone sees it.
	phoneLink?: 'iphone' | 'android';
	// Runs in the page before the screenshot.
	prepare?: (page: Page) => Promise<void>;
	// Only the top of the page, this tall: the overviews end well above the fold.
	height?: number;
	// Only these elements, together; tight: cropped to their own width too, not the page's.
	around?: string[];
	tight?: boolean;
	// What to click in this step: Playwright selectors ringed for the shot. The ring is the script's,
	// injected into the page, never the app's.
	highlight?: string[];
	// What this shot's crew answers beyond the demo (a dev server's log lines).
	crewSetup?: (crew: FakeCrew) => void;
}

// The session's latest words to the developer, mid-turn.
const say = (text: string, ref: string, secondsAgo = 4): Step => ({
	input: { type: 'assistant_text', text, ref },
	secondsAgo,
});

const MAIN_LINE = 'Search works in the tests, fourteen pass. Trying it in the browser now.';

// A blocked call on wrk1, allowed once, then a second one waiting on the developer.
const blockWrk1 = (world: State): State => {
	const ref = WRK1;
	const push = 'run git push origin crew/store/wrk1/store-api';
	const started = play(
		[
			{ input: { type: 'send', ref, text: 'Ship the email worker to staging' }, secondsAgo: 240 },
			{ input: { type: 'turn_started', ref }, secondsAgo: 238 },
			{ input: { type: 'tool', ref, name: 'Bash', summary: 'run uv run pytest' }, secondsAgo: 230 },
			{ input: { type: 'tool_result', ref, ok: true, summary: '118 passed' }, secondsAgo: 200 },
			{ input: { type: 'denied', ref, toolName: 'Bash', summary: push }, secondsAgo: 190 },
		],
		world,
	);
	const pushDenial = started.denials.at(-1);

	if (!pushDenial) {
		throw new Error('the push denial was not recorded');
	}

	return play(
		[
			{ input: { type: 'allow_denied', denialId: pushDenial.id }, secondsAgo: 150 },
			{ input: { type: 'tool', ref, name: 'Bash', summary: push }, secondsAgo: 148 },
			{
				input: {
					type: 'assistant_text',
					ref,
					text: 'Pushed the branch. The staging deploy is next.',
				},
				secondsAgo: 140,
			},
			{
				input: { type: 'denied', ref, toolName: 'Bash', summary: 'run make deploy-staging' },
				secondsAgo: 20,
			},
		],
		started,
	);
};

// store/main asks store/wrk1 how the order email is built, and the copy of wrk1 answers.
const askWrk1 = (world: State): State =>
	play(
		[
			{
				input: {
					type: 'session_ask_requested',
					ref: MAIN,
					id: 'peer-1',
					kind: 'ask',
					session: WRK1,
					text: 'Which image URLs does the order confirmation email use, and where are they built?',
					files: [],
				},
				secondsAgo: 30,
			},
			{
				input: {
					type: 'session_fork_settled',
					ref: WRK1,
					id: 'peer-1',
					status: 'answered',
					answer:
						'The email builds its own links in `store-api/app/emails/render.py`: `f"{STOREFRONT_URL}/images/products/{sku}.jpg"`. Nothing else in the API makes image URLs.',
					files: [],
					read: ['store-api/app/emails/render.py', 'store-api/app/emails/order_confirmation.html'],
				},
				secondsAgo: 18,
			},
			{
				input: {
					type: 'assistant_text',
					ref: MAIN,
					text: 'wrk1 builds the email image links in one place, so the CDN helper can replace that one line.',
				},
				secondsAgo: 10,
			},
		],
		world,
	);

// Two files waiting on store/main: chips above the box, sent with the next words.
const attachTwoFiles = (world: State): State =>
	play(
		[
			{
				input: {
					type: 'attachment_added',
					ref: MAIN,
					attachment: {
						id: 'a1b2c3d4e5f60718/cors-error.log',
						name: 'cors-error.log',
						kind: 'file',
						bytes: 18_432,
					},
				},
				secondsAgo: 20,
			},
			{
				input: {
					type: 'attachment_added',
					ref: MAIN,
					attachment: {
						id: 'f1e2d3c4b5a69788/search-spec.pdf',
						name: 'search-spec.pdf',
						kind: 'file',
						bytes: 412_000,
					},
				},
				secondsAgo: 12,
			},
		],
		world,
	);

// store/main asks to run its migrations: the permission docked above the box.
const askToMigrate = (world: State): State =>
	play(
		[
			{
				input: {
					type: 'ask_opened',
					ask: {
						id: 'p-migrate',
						ref: MAIN,
						at: Date.now() - 30_000,
						kind: 'permission',
						toolName: 'Bash',
						summary: 'run the database migrations',
						input: { command: 'uv run alembic upgrade head' },
						suggestions: [],
					},
				},
				secondsAgo: 30,
			},
		],
		world,
	);

const WEB_LOG = [
	'$ npm run dev',
	'> store-front@0.4.0 dev',
	'> vite',
	'VITE v6.2.1  ready in 412 ms',
	'➜  Local:   http://localhost:54010/',
	'[vite] hmr update /src/catalog/SearchBox.tsx',
	'[vite] hmr update /src/catalog/CatalogPage.tsx',
	'[vite] hmr update /src/catalog/ProductCard.tsx',
];

const API_LOG = [
	'$ uv run uvicorn app.main:app --reload --port 54012',
	"INFO:     Will watch for changes in these directories: ['/Users/dev/.crew/workspaces/store/main/store-api']",
	'INFO:     Uvicorn running on http://127.0.0.1:54012 (Press CTRL+C to quit)',
	'INFO:     Started reloader process [48211] using WatchFiles',
	'INFO:     Application startup complete.',
	'INFO:     127.0.0.1:61022 - "GET /products?q=mug HTTP/1.1" 200 OK',
	'INFO:     127.0.0.1:61022 - "OPTIONS /cart HTTP/1.1" 200 OK',
	'INFO:     127.0.0.1:61024 - "GET /cart HTTP/1.1" 200 OK',
	'INFO:     127.0.0.1:61024 - "POST /orders HTTP/1.1" 201 Created',
];

const sessionPath = (ref: string): string => `/chat/session/${ref}`;
const withMainLine = (world: State): State => play([say(MAIN_LINE, MAIN)], world);

// store/wrk1's web server died at its start; the other two run.
const withWebDied = (world: State): State =>
	play(
		[
			{
				input: {
					type: 'dev_servers',
					ref: WRK1,
					isSettled: true,
					servers: [
						{
							name: 'web',
							port: 54030,
							url: 'http://localhost:54030',
							state: 'died',
							detail: null,
						},
						{
							name: 'api',
							port: 54032,
							url: 'http://localhost:54032',
							state: 'running',
							detail: null,
						},
						{ name: 'worker', port: 0, url: null, state: 'running', detail: null },
					],
				},
				secondsAgo: 4,
			},
		],
		world,
	);

// store/main's tasks: one to do, one working, one done.
const withTasks = (world: State): State => {
	const task = (n: number, title: string, patch: Partial<TaskInfo>): TaskInfo => ({
		id: `a1b2c${n}`,
		n,
		title,
		status: 'not_started',
		budget: { spent: 0 },
		rounds: { count: 0 },
		created: new Date(Date.now() - n * 3_600_000).toISOString(),
		updated: new Date(Date.now() - n * 60_000).toISOString(),
		...patch,
	});
	const tasks = [
		task(1, 'Round the cart totals in euros', {
			status: 'done',
			summary: 'Totals round per line now; 6 tests added.',
		}),
		task(2, 'Empty state for a search with no results', {
			status: 'working',
			summary: 'Building the empty state.',
		}),
		task(3, 'Lazy-load the product images', {}),
	];

	return play(
		[
			{
				input: {
					type: 'worktrees',
					worktrees: world.order.map((ref) => ({
						...worktree(ref, world.sessions[ref]?.label, ref === SETUP_REF),
						...(ref === MAIN ? { tasks } : {}),
					})),
				},
				secondsAgo: 20,
			},
		],
		withMainLine(world),
	);
};

// Two sessions told apart by their colors.
const withColors = (world: State): State =>
	play(
		[
			{ input: { type: 'set_color', ref: MAIN, color: '#a98bff' }, secondsAgo: 20 },
			{ input: { type: 'set_color', ref: WRK1, color: '#3fc6c6' }, secondsAgo: 20 },
		],
		world,
	);

// One of a session's cards, opened beside it.
const openBeside = async (page: Page, card: string): Promise<void> => {
	await page.locator('.os-main .os-pane-btn', { hasText: card }).click();
	await page.locator('.os-side').getByRole('heading', { name: card }).waitFor();
};

// A card of one of the pages (Workstreams, Repos, Settings), opened beside it.
const openRow = async (page: Page, id: string, title: string): Promise<void> => {
	await page.locator(`.os-main [data-ref="${id}"]`).getByRole('button', { name: 'Open' }).click();
	await page.locator('.os-side').getByRole('heading', { name: title }).waitFor();
};

const openWorkstream = (page: Page, ref: string): Promise<void> => openRow(page, ref, ref);

const openSetting = (page: Page, id: string, title: string): Promise<void> =>
	openRow(page, id, title);

// A Mac that has just installed crew: nothing but Crew.
const newMac = (): State =>
	play([
		{
			input: { type: 'worktrees', worktrees: [worktree(SETUP_REF, 'Setup', true)] },
			secondsAgo: 60,
		},
		{ input: { type: 'session_started', ref: SETUP_REF }, secondsAgo: 50 },
		{ input: { type: 'session_model', ref: SETUP_REF, model: MODEL }, secondsAgo: 50 },
	]);

// store/wrk1 installing: what Crew's own command started.
const reinstallWrk1 = (crew: FakeCrew): void => {
	void crew.runCrew(LOCAL_MACHINE, { type: 'setup_rerun', ref: WRK1 });
};

// The site's front page: Crew setting up its example, a web shop of three repos. frontend is proved,
// backend is being tried in a fresh copy, infra is next.
const shopRemote = (name: string): string => `git@github.com:you/${name}.git`;

const SHOP_REPOS: CrewProject[] = [
	{
		name: 'frontend',
		path: `${LOCAL_HOME}/.crew/projects/frontend`,
		dev_servers: [{ name: 'web', port: 5173, command: 'npm run dev' }],
		bindings: [{ var: 'VITE_API_URL', value: '{{backend/api}}' }],
		remote: shopRemote('frontend'),
	},
	{
		name: 'backend',
		path: `${LOCAL_HOME}/.crew/projects/backend`,
		dev_servers: [{ name: 'api', port: 8000, command: 'uv run uvicorn app.main:app --port $PORT' }],
		remote: shopRemote('backend'),
	},
	{
		name: 'infra',
		path: `${LOCAL_HOME}/.crew/projects/infra`,
		dev_servers: [],
		remote: shopRemote('infra'),
	},
];

const CHECK_MS = 60_000;

const seedShop = (crew: FakeCrew): void => {
	const mac = crew.machines[LOCAL_MACHINE];

	if (!mac) {
		return;
	}

	const checkOf = (name: string, startedAt: number) => ({
		startedAt,
		projects: [name],
		failing: [],
		kept: [],
	});

	mac.projects = SHOP_REPOS;
	mac.workspaces = [];
	mac.worktrees = [];
	mac.checks = {
		frontend: checkOf('frontend', 0),
		// Into its last step, its dev server.
		backend: checkOf('backend', Date.now() - CHECK_MS * 0.8),
	};
};

const setUpTheShop = (): State => {
	const { steps, at } = timeline();

	at(
		600,
		{ type: 'worktrees', worktrees: [worktree(SETUP_REF, 'Setup', true)] },
		{ type: 'session_started', ref: SETUP_REF },
		{ type: 'session_model', ref: SETUP_REF, model: MODEL },
		{ type: 'context_usage', ref: SETUP_REF, used: 61_000, max: 1_000_000 },
	);
	at(
		95,
		{
			type: 'send',
			ref: SETUP_REF,
			text: 'Add our frontend, backend and infra repos and work out how they run',
		},
		{ type: 'turn_started', ref: SETUP_REF },
		...SHOP_REPOS.flatMap(({ name }) =>
			crewRan(`crew add repo ${name} ${shopRemote(name)}`, `Added repo ${name}`),
		),
		...SHOP_REPOS.flatMap((repo) =>
			(repo.dev_servers ?? []).flatMap(({ name, command, port }) =>
				crewRan(
					`crew dev add ${repo.name} --name=${name} --cmd='${command}' --port=${port}`,
					`Added dev server '${name}'`,
				),
			),
		),
		...crewRan(
			"crew add binding frontend VITE_API_URL '{{backend/api}}'",
			'Added binding VITE_API_URL',
		),
		...crewRan('crew check repo frontend --wait', 'frontend: ok'),
		{
			type: 'tool',
			ref: SETUP_REF,
			name: 'Bash',
			summary: 'run crew check repo backend --wait',
		},
	);

	return play(steps);
};

// Only the top of the page: the site fades it out before the box.
const shopShot = (name: string, width: number, height: number): Shot => ({
	name,
	dir: 'site',
	path: sessionPath(SETUP_REF),
	viewport: { width, height: height + 260 },
	height,
	isSharp: true,
	runMs: CHECK_MS,
	stage: setUpTheShop,
	crewSetup: seedShop,
});

const SHOTS: Shot[] = [
	shopShot('setup-wide', 1240, 700),
	shopShot('setup-medium', 820, 640),
	shopShot('setup-narrow', PHONE.width, 620),
	{
		name: 'hero',
		path: sessionPath(REMOTE_MAIN),
		stage: (world) =>
			play(
				[
					say(
						'Build box, store main: product cards and the cart use the CDN now, nine tests pass. The confirmation email is next.',
						REMOTE_MAIN,
					),
				],
				world,
			),
		prepare: (page) => openBeside(page, 'Dev servers'),
	},
	{ name: 'home', path: '/chat', world: { isWrk1Asking: true }, stage: withColors },
	{ name: 'sessions', path: '/chat/sessions', world: { isWrk1Asking: true }, stage: withColors },
	{ name: 'session', path: sessionPath(MAIN), stage: withMainLine },
	{ name: 'question', path: sessionPath(WRK1), world: { isWrk1Asking: true } },
	{
		name: 'permission',
		path: sessionPath(MAIN),
		stage: (world) => askToMigrate(withMainLine(world)),
	},
	{
		name: 'approval',
		path: sessionPath(WRK1),
		world: { isWrk1Done: true },
		stage: blockWrk1,
	},
	{
		name: 'tasks',
		path: sessionPath(MAIN),
		stage: withTasks,
		prepare: (page) => openBeside(page, 'Tasks'),
	},
	{
		name: 'dev-logs',
		path: sessionPath(MAIN),
		stage: withMainLine,
		crewSetup: (crew) => crew.setDevLogs('web', WEB_LOG),
		prepare: async (page) => {
			await openBeside(page, 'Dev servers');
			await page.getByRole('button', { name: 'web logs' }).click();
			await page.getByText('$ npm run dev').waitFor();
		},
	},
	{
		name: 'attachments',
		path: sessionPath(MAIN),
		stage: (world) => attachTwoFiles(withMainLine(world)),
		around: ['.os-composer-wrap'],
		tight: true,
	},
	{
		name: 'start-session',
		path: '/chat/sessions',
		prepare: async (page) => {
			await page.getByRole('button', { name: 'Start a session' }).click();
			await page.locator('.os-side').getByText('Build box').first().waitFor();
		},
	},
	{ name: 'settings', path: '/chat/settings' },
	{
		name: 'settings-your-phone',
		path: '/chat/settings',
		prepare: async (page) => {
			await page.locator('.os-main [data-ref="phone"] button').first().click();
			await page.getByRole('button', { name: 'New code' }).click();
			await page.locator('.qr svg').waitFor();
		},
	},
	{ name: 'phone-session', path: sessionPath(MAIN), viewport: PHONE, stage: withMainLine },
	{
		name: 'phone-sessions',
		path: '/chat/sessions',
		viewport: PHONE,
		world: { isWrk1Asking: true },
		stage: withColors,
	},
	{
		name: 'phone-question',
		path: sessionPath(WRK1),
		viewport: PHONE,
		world: { isWrk1Asking: true },
	},
	{ name: 'phone-install-iphone', viewport: PHONE, phoneLink: 'iphone' },
	{
		name: 'phone-install-android',
		viewport: PHONE,
		phoneLink: 'android',
		// Chrome offers the install once it decides the page can be one: the event it fires.
		prepare: async (page) => {
			await page.evaluate(() => {
				const event = Object.assign(new Event('beforeinstallprompt'), {
					prompt: async () => undefined,
					userChoice: Promise.resolve({ outcome: 'dismissed' }),
				});

				window.dispatchEvent(event);
			});
			await page.getByRole('button', { name: 'Install' }).waitFor();
		},
	},

	// The first run and Crew.
	{ name: 'first-run', dir: 'crew', path: '/', crew: 'empty', firstRun: 'new', stage: newMac },
	{
		name: 'first-repo',
		dir: 'crew',
		path: '/',
		crew: 'empty',
		firstRun: 'underway',
		stage: newMac,
	},
	{ name: 'crew', dir: 'crew', path: sessionPath(SETUP_REF) },
	{
		name: 'installing',
		dir: 'crew',
		path: sessionPath(SETUP_REF),
		world: { isCrewNew: true },
		stage: (world) =>
			play(
				[
					{
						type: 'send',
						ref: SETUP_REF,
						text: 'store/wrk1 fails to install, set it up again',
					} as const,
					{ type: 'turn_started', ref: SETUP_REF } as const,
					...crewRan(`crew setup ${WRK1}`, 'Installing store/wrk1'),
				].map((input) => ({ input, secondsAgo: 30 })),
				world,
			),
		// Slow enough to be caught under way.
		runMs: 12_000,
		crewSetup: reinstallWrk1,
		prepare: async (page) => {
			await page
				.locator('.os-side [data-check="install"][data-state="running"]')
				.waitFor({ timeout: 15_000 });
		},
	},

	// What crew holds, and its settings.
	{ name: 'workstreams', dir: 'crew', path: '/chat/workstreams' },
	{
		name: 'workstream',
		dir: 'crew',
		path: '/chat/workstreams',
		prepare: (page) => openWorkstream(page, MAIN),
	},
	{
		name: 'workstream-logs',
		dir: 'crew',
		path: '/chat/workstreams',
		crewSetup: (crew) => crew.setDevLogs('api', API_LOG),
		prepare: async (page) => {
			await openWorkstream(page, MAIN);
			await page.locator('.srv-line[data-server="api"]').click();
			await page.getByText('Application startup complete.').waitFor();
		},
	},
	{
		name: 'new-workstream',
		dir: 'crew',
		path: '/chat/workstreams',
		prepare: async (page) => {
			await page.locator('.os-main').getByRole('button', { name: 'New workstream' }).click();
			const form = page.locator('.os-side');

			await form.getByRole('heading', { name: 'New workstream' }).waitFor();
			await form.getByLabel('store-front').check();
			await form.getByLabel('store-api').check();
			await form.getByRole('textbox', { name: 'Name' }).fill('search');
			await form.getByText('Makes store/search and installs it.').waitFor();
		},
	},
	{
		name: 'remove-workstream',
		dir: 'crew',
		path: '/chat/workstreams',
		prepare: async (page) => {
			await openWorkstream(page, WRK1);
			await page.locator('.os-side').getByText('Change or remove').click();
			await page
				.locator('.os-side')
				.getByRole('button', { name: /^Remove/ })
				.click();
			await page.getByRole('dialog').locator('.cost').waitFor();
		},
	},
	{
		name: 'server-died',
		dir: 'crew',
		path: '/chat/workstreams',
		stage: withWebDied,
		// wrk1 started in a shell without node on its PATH: web died at once, api and the worker run.
		crewSetup: (crew) => {
			const wrk1 = crew.machines[LOCAL_MACHINE]?.worktrees.find((row) => row.ref === WRK1);

			if (wrk1) {
				wrk1.devRunning = true;
			}

			crew.setAnswer('dev_status', () => [
				{
					worktree: WRK1,
					project: 'store-front',
					server_name: 'web',
					external_port: 5173,
					url: 'http://localhost:54030',
				},
				{
					worktree: WRK1,
					project: 'store-api',
					server_name: 'api',
					external_port: 8000,
					url: 'http://localhost:54032',
				},
				{ worktree: WRK1, project: 'store-api', server_name: 'worker', external_port: 0, url: '' },
			]);
			crew.setAnswer('dev_check', () => [
				{
					project: 'store-front',
					server: 'web',
					port: 54030,
					alive: false,
					listening: false,
					referenced: true,
					tail: 'zsh: command not found: npm',
					took_ms: 4000,
				},
				{
					project: 'store-api',
					server: 'api',
					port: 54032,
					alive: true,
					listening: true,
					referenced: true,
					took_ms: 2400,
				},
				{
					project: 'store-api',
					server: 'worker',
					port: 0,
					alive: true,
					listening: false,
					referenced: false,
					took_ms: 4000,
				},
			]);
			crew.setDevLogs('web', ['$ npm run dev', 'zsh: command not found: npm']);
		},
		prepare: async (page) => {
			await openWorkstream(page, WRK1);
			await page.getByText('zsh: command not found: npm').first().waitFor();
		},
	},
	{
		name: 'repo',
		dir: 'crew',
		path: '/chat/repos',
		prepare: (page) => openRow(page, 'store-api', 'store-api'),
	},
	{
		name: 'add-repo',
		dir: 'crew',
		path: '/chat/repos',
		prepare: async (page) => {
			await page.locator('.os-main').getByRole('button', { name: 'Add a repo' }).click();
			await page.locator('.os-side input').first().fill(STORE_FRONT_REMOTE);
		},
	},
	{
		name: 'machines',
		dir: 'crew',
		path: '/chat/settings',
		prepare: async (page) => {
			await openSetting(page, 'machines', 'Machines');
			await page.getByRole('button', { name: 'Add a machine' }).click();
			await page.getByLabel('SSH address').fill(`dev@${REMOTE}-2`);
			await page.getByLabel('Name').fill('Test box');
		},
	},
	{
		name: 'machine-crew',
		dir: 'crew',
		path: sessionPath(SETUP_REF),
		world: { isCrewNew: true },
		stage: (world) =>
			play(
				crewSetUpTheBox().map((input) => ({ input, secondsAgo: 300 })),
				world,
			),
	},
	{
		name: 'backups',
		dir: 'crew',
		path: '/chat/settings',
		prepare: (page) => openSetting(page, 'backups', 'Backups'),
	},
	{
		name: 'network',
		dir: 'crew',
		path: '/chat/settings',
		prepare: async (page) => {
			await openSetting(page, 'network', 'Addresses and proxy');
			await page.getByRole('button', { name: 'Trust on other devices' }).click();
			await page.getByText('crew-ca.pem').first().waitFor();
		},
	},
	{
		name: 'disk',
		dir: 'crew',
		path: '/chat/settings',
		prepare: (page) => openSetting(page, 'disk', 'Disk'),
	},

	// Pieces of a session the tutorials point at.
	{
		name: 'composer-chips',
		dir: 'tutorials',
		path: sessionPath(MAIN),
		stage: withMainLine,
		around: ['.os-composer-wrap'],
		tight: true,
	},
	{
		name: 'context-menu',
		dir: 'tutorials',
		path: sessionPath(MAIN),
		stage: withMainLine,
		prepare: async (page) => {
			await page.locator('.ctx-meter').click();
			await page.locator('.ctx-menu').waitFor();
		},
		around: ['.os-composer-wrap', '.ctx-menu'],
		tight: true,
	},
	{
		name: 'ask-cards',
		dir: 'tutorials',
		path: sessionPath(MAIN),
		stage: (world) => askWrk1(world),
	},
];

type Clip = { x: number; y: number; width: number; height: number };

// A margin around a cropped shot, so a ring at its edge is not cut.
const RING_MARGIN = 12;
const RING_CLASS = 'docs-click-here';

const findClip = async (page: Page, shot: Shot): Promise<Clip | null> => {
	const viewport = shot.viewport ?? VIEWPORT;

	if (shot.height) {
		return { x: 0, y: 0, width: viewport.width, height: shot.height };
	}

	if (!shot.around) {
		return null;
	}

	const boxes = await Promise.all(
		shot.around.map((selector) => page.locator(selector).first().boundingBox()),
	);
	const margin = shot.tight || shot.highlight ? RING_MARGIN : 0;
	const top = Math.max(0, Math.min(...boxes.map((box) => box?.y ?? viewport.height)) - margin);
	const bottom = Math.min(
		viewport.height,
		Math.max(...boxes.map((box) => (box ? box.y + box.height : 0))) + margin,
	);

	if (!shot.tight) {
		return { x: 0, y: top, width: viewport.width, height: bottom - top };
	}

	const left = Math.max(0, Math.min(...boxes.map((box) => box?.x ?? 0)) - margin);
	const right = Math.min(
		viewport.width,
		Math.max(...boxes.map((box) => (box ? box.x + box.width : 0))) + margin,
	);

	return { x: left, y: top, width: right - left, height: bottom - top };
};

// "Click this": a white ring and a soft glow around each element, drawn over the page for the shot.
const ringClickTargets = async (page: Page, selectors: string[]): Promise<void> => {
	await page.addStyleTag({
		content: `.${RING_CLASS} { outline: 2px solid rgba(255, 255, 255, 0.92) !important; outline-offset: 3px !important; box-shadow: 0 0 0 7px rgba(255, 255, 255, 0.14) !important; border-radius: 10px; }`,
	});

	for (const selector of selectors) {
		await page
			.locator(selector)
			.first()
			.evaluate((element, name) => element.classList.add(name), RING_CLASS);
	}
};

const shoot = async (browser: Browser, gateway: Gateway, shot: Shot): Promise<void> => {
	const viewport = shot.viewport ?? VIEWPORT;
	const isPhone = viewport.width <= PHONE.width;
	const context = await browser.newContext({
		viewport,
		...(isPhone || shot.isSharp ? { deviceScaleFactor: 2 } : {}),
		...(isPhone ? { hasTouch: true } : {}),
		...(shot.phoneLink ? { userAgent: PHONE_AGENTS[shot.phoneLink] } : {}),
		permissions: ['microphone'],
		// The page at rest: nothing moving.
		reducedMotion: 'reduce',
	});

	// Localhost only: nothing leaves the machine.
	await context.route('**/*', (route) =>
		new URL(route.request().url()).hostname === 'localhost' ? route.continue() : route.abort(),
	);

	try {
		// Voice's button, off: the tab would turn it on as it opens.
		await context.addInitScript(() => localStorage.setItem('voiceos.os.voice', 'off'));
		const page = await context.newPage();
		const errors: string[] = [];

		page.on('pageerror', (error) => errors.push(error.message));
		await page.goto(`http://localhost:${gateway.port}/login?token=${TOKEN}`);
		await page.goto(
			`http://localhost:${gateway.port}${shot.phoneLink ? '/phone/docs-shot' : (shot.path ?? '/chat/sessions')}`,
		);
		await page.waitForSelector('.os-main h2, .os-inst');
		await shot.prepare?.(page);
		// The stream scrolls to its end, crew's reads land and the mic settles.
		await page.waitForTimeout(1200);

		if (shot.highlight) {
			await ringClickTargets(page, shot.highlight);
		}

		if (errors.length > 0) {
			throw new Error(`${shot.name}: the page threw: ${errors.join('; ')}`);
		}

		const dir = join(IMAGES_DIR, shot.dir ?? 'chat');
		mkdirSync(dir, { recursive: true });
		const path = join(dir, `${shot.name}.png`);
		const clip = await findClip(page, shot);

		await page.screenshot({ path, ...(clip ? { clip } : {}) });
		console.log(`wrote ${path}`);
	} finally {
		await context.close();
	}
};

// Names given (`bun run docs:screenshots question approval`): only those shots are retaken. A
// misspelt name would otherwise take nothing and still exit clean.
// A name takes every shot of that name; <dir>/<name> (crew/crew) takes one.
const shotId = (shot: Shot): string => `${shot.dir ?? 'chat'}/${shot.name}`;

const isPicked = (shot: Shot, only: string[]): boolean =>
	only.length === 0 || only.includes(shot.name) || only.includes(shotId(shot));

const readOnlyShots = (): string[] => {
	const only = process.argv.slice(2);
	const known = SHOTS.flatMap((shot) => [shot.name, shotId(shot)]);
	const unknown = only.filter((name) => !known.includes(name));

	if (unknown.length > 0) {
		throw new Error(
			`unknown shot ${unknown.join(', ')}; shots are: ${SHOTS.map(shotId).join(', ')}`,
		);
	}

	return only;
};

const main = async (): Promise<void> => {
	const only = readOnlyShots();
	configureLog({ quiet: true });
	const store = new SnapshotStore();
	// One fake crew per shot, so a new Mac starts from nothing.
	let crew: FakeCrew = createFakeCrew();
	let firstRun: FirstRunState = 'done';
	const runCrew: RunSetupCommand = (machine, command) => crew.runCrew(machine, command);
	// Chat's server side with its providers scripted: no key, no call.
	const { os, switches } = createScriptedOs();
	const { keys } = switches;
	const gateway = startGateway({
		store,
		token: TOKEN,
		port: 0,
		index,
		listAllowedOrigins: (port) => listAllowedOrigins({ port, proxyHost: null, proxyPort: null }),
		// The page's clicks and mic go nowhere: each shot is of a fixed state.
		readHealth: () => ({}),
		// Any phone's link opens: the install guide's shots.
		findPhone: () => ({ id: 'p1', name: 'Phone', keySha256: '', created: '' }),
		runCrew,
		firstRun: {
			isOnboarded: () => firstRun === 'done',
			isUnderway: () => firstRun === 'underway',
			begin: () => undefined,
			finish: () => undefined,
		},
		readClaude: () => Promise.resolve({ isInstalled: true, isSignedIn: true }),
		os,
	});
	let browser: Browser | null = null;

	try {
		browser = await chromium.launch({
			args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
		});

		for (const shot of SHOTS.filter((shot) => isPicked(shot, only))) {
			const world = buildWorld(shot.world);
			const staged = shot.stage ? shot.stage(world) : world;

			crew = createFakeCrew({
				seed: shot.crew === 'empty' ? 'empty' : 'golden',
				remotes: [REMOTE],
				...(shot.runMs ? { runMs: shot.runMs } : {}),
			});

			if (shot.crew !== 'empty') {
				demoCrew(crew);
			}

			shot.crewSetup?.(crew);
			store.snapshot = staged;
			firstRun = shot.firstRun ?? 'done';
			switches.keys = shot.firstRun ? NO_KEYS : keys;
			await shoot(browser, gateway, shot);
		}
	} finally {
		await browser?.close();
		await os.stop();
		gateway.stop();
	}
};

await main();
