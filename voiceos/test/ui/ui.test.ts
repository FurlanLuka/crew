// The real UI bundle and gateway, with a store the test drives instead of Claude workers and the
// fake crew behind /api/crew. Voice OS's half; Set up's is setup.test.ts.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import index from '../../src/web/index.html';
import { listAllowedOrigins } from '../../src/gateway/auth.js';
import { startGateway, type Gateway } from '../../src/gateway/server.js';
import { attachFileTo } from '../../src/gateway/attach.js';
import { createPhones } from '../../src/gateway/phones.js';
import { storeAttachment } from '../../src/sessions/attachments.js';
import { configureLog } from '../../src/log.js';
import type {
	Action,
	ClientMessage,
	PendingAsk,
	View,
	WorktreeInfo,
} from '../../src/shared/protocol.js';
import { isActive } from '../../src/shared/active.js';
import type { TaskInfo, TaskStatus } from '../../src/shared/tasks.js';
import { Store } from '../../src/state/store.js';
import { createFakeCrew } from '../support/fake-crew.js';

const TOKEN = 'b'.repeat(64);
const createWorktree = (ref: string, isPinned = false): WorktreeInfo => ({
	ref,
	label: ref,
	branch: `crew/${ref}`,
	cwd: `/w/${ref}`,
	dirs: [],
	isPinned,
});

interface ReceivedMessage {
	message: ClientMessage;
	client: string;
}

interface SignedInTab {
	context: BrowserContext;
	page: Page;
}

interface MicTab extends SignedInTab {
	client: string;
}

interface SpeakerTab {
	page: Page;
	client: string;
	done: () => string[];
}

let browser: Browser;
let gateway: Gateway;
let store: Store;
const received: ReceivedMessage[] = [];
let heldActions: Action[] | null = null;
// Which client claimed the main screen, in order: the gateway takes claim_main itself.
const claims: string[] = [];
const audioChunks: number[] = [];
// Which client each audio chunk came from, in the same order.
const audioClients: string[] = [];
const effects: string[] = [];

const waitUntil = async (check: () => boolean, timeoutMs = 5000): Promise<void> => {
	const deadline = Date.now() + timeoutMs;

	while (!check()) {
		if (Date.now() > deadline) {
			throw new Error('condition not met in time');
		}

		await Bun.sleep(20);
	}
};

const ensureIdle = async (ref: string): Promise<void> => {
	// Earlier tests leave sessions in any state: bring this one to a quiet idle.
	const status = store.state.sessions[ref]?.status;

	if (status === 'stopped') {
		store.dispatch({ type: 'activate', ref });
	} else if (status === 'running' || status === 'blocked') {
		store.dispatch({ type: 'interrupt', ref });
		store.dispatch({ type: 'turn_ended', ref, costUsd: 0, text: '' });
	}

	await waitUntil(() => store.state.sessions[ref]?.status === 'idle');
};

const crew = createFakeCrew();
const filesRoot = mkdtempSync(join(tmpdir(), 'voiceos-ui-files-'));
// A phone signed in with its own key, as crew's phones add writes it: only the key's hash on disk.
const PHONE_KEY = 'phone-key-0123456789abcdefghijkl';
const phonesFile = join(filesRoot, 'phones.json');
writeFileSync(
	phonesFile,
	JSON.stringify({
		phones: [
			{
				id: 'p3fa9c1',
				name: 'Phone',
				key_sha256: createHash('sha256').update(PHONE_KEY).digest('hex'),
				created: '2026-10-26T09:00:00Z',
			},
		],
	}),
);
const phones = createPhones({ phonesFile, seenFile: join(filesRoot, 'phones-seen.json') });

const startServer = (port = 0): Gateway => {
	return startGateway({
		runCrew: crew.runCrew,
		findPhone: phones.findPhone,
		onMainConnection: (client) => claims.push(client),
		recordPhoneSeen: phones.recordSeen,
		attachFile: attachFileTo({
			readState: () => store.state,
			dispatch: (observation) => store.dispatch(observation),
			store: (file) =>
				storeAttachment({
					...file,
					dir: join(filesRoot, 'attachments'),
					mediaDir: join(filesRoot, 'media'),
				}),
		}),
		store,
		token: TOKEN,
		port,
		index,
		listAllowedOrigins: (serverPort) =>
			listAllowedOrigins({ port: serverPort, proxyHost: null, proxyPort: null }),
		onMessage: (message, client) => {
			received.push({ message, client });

			if (message.type === 'action') {
				// A slow server, for the tests of what a page shows before the server answers.
				if (heldActions) {
					heldActions.push(message.action);
				} else {
					store.dispatch(message.action);
				}
			}
		},
		onAudio: (chunk, client) => {
			audioChunks.push(chunk.byteLength);
			audioClients.push(client);
		},
		readHealth: () => ({}),
		// No hot reload: its socket would push every file another process saves into pages the test already closed.
		development: false,
	});
};

// An uncaught error in the page (a component that throws while rendering) fails the test it happened in.
const pageErrors: string[] = [];

const watchErrors = (page: Page): void => {
	page.on('pageerror', (error) =>
		pageErrors.push(`${error.message}\n${(error.stack ?? '').slice(0, 900)}`),
	);
};

// A tab opened after this one took the main screen: this one is used here again, so it listens,
// speaks and takes clicks.
const takeMainScreen = async (page: Page): Promise<void> => {
	const button = page.getByRole('button', { name: 'Use here' });

	await button.click({ timeout: 5000 });
	await button.waitFor({ state: 'detached', timeout: 5000 });
};

const chooseMode = async (page: Page, name: string): Promise<void> => {
	await page.getByRole('button', { name: 'Listening mode' }).click();
	await page.getByRole('menuitemradio', { name }).click();
};

const readMode = (page: Page): Promise<string | null> =>
	page.locator('.mode-button').getAttribute('data-mode');

const signIn = async (beforeLoad?: () => void): Promise<SignedInTab> => {
	const context = await browser.newContext({ permissions: ['microphone'] });

	if (beforeLoad) {
		await context.addInitScript(beforeLoad);
	}

	const page = await context.newPage();
	watchErrors(page);
	// The login lands on Home; Voice OS is /voice, on whatever screen every tab is showing.
	await page.goto(`http://localhost:${gateway.port}/login?token=${TOKEN}`);
	await page.goto(`http://localhost:${gateway.port}/voice`);
	await page.waitForSelector('.vo-top');

	return { context, page };
};

beforeAll(async () => {
	configureLog({ quiet: true });
	store = new Store();
	store.onEffect((effect) => {
		effects.push(effect.type);

		// Stand in for a worker so an activated session reaches idle.
		if (effect.type === 'worker_start') {
			queueMicrotask(() => store.dispatch({ type: 'session_started', ref: effect.ref }));
		}
	});
	store.dispatch({
		type: 'worktrees',
		worktrees: [
			createWorktree('setup', true),
			createWorktree('store-front/main'),
			createWorktree('checkout-api/main'),
		],
	});
	// crew knows checkout-api/main too, with a project that has dev servers: its Dev servers panel
	// shows whether or not they run.
	crew.machines.local?.workspaces.push({
		name: 'checkout-api',
		projects: [{ name: 'store-api', mode: 'worktree' }],
		worktrees: ['main'],
	});
	// Most tests talk to these two; an inactive session has no input box (the 'active' block).
	store.dispatch({ type: 'activate', ref: 'store-front/main' });
	store.dispatch({ type: 'activate', ref: 'checkout-api/main' });
	gateway = startServer();
	browser = await chromium.launch({
		args: [
			'--use-fake-ui-for-media-stream',
			'--use-fake-device-for-media-stream',
			'--autoplay-policy=no-user-gesture-required',
		],
	});
});

afterEach(() => {
	// A test that failed with voice off must not fail every mic test after it.
	if (store.state.voiceOff) {
		store.dispatch({ type: 'set_voice_off', voiceOff: false });
	}

	const errors = pageErrors.splice(0);
	expect(errors).toEqual([]);
});

afterAll(async () => {
	await browser?.close();
	gateway?.stop();
	rmSync(filesRoot, { recursive: true, force: true });
});

describe('voice os ui', () => {
	it('without signing in → the "open crew from a terminal" card, no state', async () => {
		const context = await browser.newContext();
		const page = await context.newPage();
		watchErrors(page);
		await page.goto(`http://localhost:${gateway.port}/`);

		await expect(
			page.getByText('Open crew from a terminal').waitFor({ timeout: 10_000 }),
		).resolves.toBeUndefined();
		await context.close();
	}, 20_000);

	it('Home → Voice OS plays its moment, then Home: one row per workstream under its project, never the setup session', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'active' } });
		const context = await browser.newContext({ permissions: ['microphone'] });
		const page = await context.newPage();
		watchErrors(page);
		await page.goto(`http://localhost:${gateway.port}/login?token=${TOKEN}`);
		await page.getByRole('main', { name: 'Home' }).waitFor({ timeout: 10_000 });
		expect(await page.locator('.launch-choice').allInnerTexts()).toEqual([
			expect.stringContaining('Voice OS'),
			expect.stringContaining('Set up'),
		]);

		await page.locator('.launch-choice', { hasText: 'Voice OS' }).click();
		await page.locator('.vo-moment .wordmark', { hasText: 'Voice OS' }).waitFor({ timeout: 5000 });
		await page.locator('section[aria-label="Home"]').waitFor({ timeout: 5000 });
		expect(new URL(page.url()).pathname).toBe('/voice');

		const refs = await page
			.locator('.ws-home-row')
			.evaluateAll((rows) => rows.map((row) => row.getAttribute('data-ref')));
		expect(refs).toEqual(['checkout-api/main', 'store-front/main']);
		expect(await page.locator('.ws-home-gh h2').allInnerTexts()).toEqual([
			'checkout-api',
			'store-front',
		]);
		expect(await page.locator('.vo-tab[data-ref]').count()).toBe(2);
		await context.close();
	}, 20_000);

	it('Home → Voice OS while voice is off → its moment with "Voice" struck through', async () => {
		store.dispatch({ type: 'set_voice_off', voiceOff: true });
		const context = await browser.newContext({ permissions: ['microphone'] });
		const page = await context.newPage();
		watchErrors(page);
		await page.goto(`http://localhost:${gateway.port}/login?token=${TOKEN}`);
		await page.getByRole('main', { name: 'Home' }).waitFor({ timeout: 10_000 });

		await page.locator('.launch-choice', { hasText: 'Voice OS' }).click();
		await page.locator('.vo-moment .struck', { hasText: 'Voice' }).waitFor({ timeout: 5000 });
		await context.close();
	}, 20_000);

	it('click a row in one tab → both tabs open that session (server-driven view), and the address follows', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'active' } });
		const firstTab = await signIn();
		const secondTab = await signIn();
		// The tab opened last is the main screen; the first follows its view under its overlay.
		await secondTab.page.locator('.ws-home-row[data-ref="store-front/main"] .ws-home-open').click();

		await firstTab.page
			.locator('.vo-tab[aria-current="true"][data-ref="store-front/main"]')
			.waitFor({ timeout: 5000 });
		// Active, so it opens inside Active.
		expect(store.state.view).toEqual({ kind: 'session', ref: 'store-front/main', from: 'active' });
		await firstTab.page.waitForURL('**/voice/session/store-front/main');
		await firstTab.context.close();
		await secondTab.context.close();
	}, 20_000);

	it('permission → clicking Yes resolves the ask with allow', async () => {
		const { context, page } = await signIn();
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		store.dispatch({
			type: 'ask_opened',
			ask: {
				id: 'ui-p1',
				ref: 'store-front/main',
				at: 1,
				kind: 'permission',
				toolName: 'Bash',
				summary: 'run git push',
				input: { command: 'git push' },
				suggestions: [],
			},
		});
		const sheet = page.locator('section[aria-label="permission"]');
		await sheet.getByText('Run this command?').waitFor({ timeout: 5000 });
		expect(await sheet.locator('.sh-cmd').innerText()).toBe('$git push');
		await sheet.getByRole('button', { name: 'Allow', exact: true }).click();

		await waitUntil(() => store.state.asks.length === 0);
		const answer = received
			.map((entry) => entry.message)
			.find(
				(message) => message.type === 'action' && message.action.type === 'answer_permission',
			) as { type: 'action'; action: Extract<Action, { type: 'answer_permission' }> } | undefined;
		expect(answer?.action).toEqual({
			type: 'answer_permission',
			askId: 'ui-p1',
			decision: 'allow',
		});
		expect(store.state.asks).toEqual([]);
		await context.close();
	}, 20_000);

	it('question → clicking an option answers with its label', async () => {
		const { context, page } = await signIn();
		// Another session's question docks only on its own screen.
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'checkout-api/main' } });
		store.dispatch({
			type: 'ask_opened',
			ask: {
				id: 'ui-q1',
				ref: 'checkout-api/main',
				at: 2,
				kind: 'question',
				input: {},
				questions: [
					{
						question: 'Where should events go?',
						multiSelect: false,
						options: [
							{ label: 'New table' },
							{ label: 'Reuse orders', description: 'No migration.' },
						],
					},
				],
			},
		});
		await page.getByRole('button', { name: /Reuse orders/ }).waitFor({ timeout: 5000 });
		await page.getByRole('button', { name: /Reuse orders/ }).click();

		await waitUntil(() =>
			received.some(
				(entry) =>
					entry.message.type === 'action' && entry.message.action.type === 'answer_question',
			),
		);
		expect(
			received.some(
				(entry) =>
					entry.message.type === 'action' &&
					entry.message.action.type === 'answer_question' &&
					entry.message.action.answers['Where should events go?'] === 'Reuse orders',
			),
		).toBe(true);
		await context.close();
	}, 20_000);

	it('session tabs move by drag and by Alt+arrows; their order is the active set', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'active' } });
		const original = [...store.state.active];
		const { context, page } = await signIn();
		const readTabRefs = () =>
			page
				.locator('.vo-tab[data-ref]')
				.evaluateAll((tabs) => tabs.map((tab) => tab.getAttribute('data-ref') ?? ''));
		const at = (ref: string) => store.state.active.indexOf(ref);
		// The page redraws once the server's state reaches it.
		const expectTabsToStart = (refs: string[]) =>
			page.waitForFunction(
				(want) =>
					[...document.querySelectorAll('.vo-tab[data-ref]')]
						.slice(0, want.length)
						.map((tab) => tab.getAttribute('data-ref'))
						.join(' ') === want.join(' '),
				refs,
				{ timeout: 5000 },
			);

		try {
			const refs = await readTabRefs();
			expect(refs.length).toBeGreaterThanOrEqual(2);
			const [first = '', second = ''] = refs;
			const tab = (ref: string) => page.locator(`.vo-tab[data-ref="${ref}"]`);

			// Dropped on the left half of the first tab: it lands before it.
			await tab(second).dragTo(tab(first), { targetPosition: { x: 3, y: 8 } });
			await waitUntil(() => at(second) < at(first));
			await expectTabsToStart([second, first]);

			// Alt+→ moves the focused tab one place along, and it keeps the focus.
			await tab(second).focus();
			await page.keyboard.press('Alt+ArrowRight');
			await waitUntil(() => at(first) < at(second));
			await expectTabsToStart([first, second]);
			expect(await tab(second).evaluate((element) => element === document.activeElement)).toBe(
				true,
			);
			// Nothing else moved the screen.
			expect(store.state.view).toEqual({ kind: 'active' });
		} finally {
			store.dispatch({ type: 'active_loaded', refs: original });
			await context.close();
		}
	}, 20_000);

	// Groups are server state shared by every test: each test takes its own back off in finally.
	const clearGroups = () => {
		for (const group of store.state.groups) {
			store.dispatch({ type: 'ungroup', id: group.id });
		}
	};

	it('a tab dropped on the middle of another → named, coloured → a group chip; opened it is the whole bar; Esc closes it, the next goes up; its menu ungroups', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		const view = store.state.view;
		const { context, page } = await signIn();
		const tab = (ref: string) => page.locator(`.vo-tab[data-ref="${ref}"]`);
		const sentSince = (from: number, type: string) =>
			received
				.slice(from)
				.filter((entry) => entry.message.type === 'action' && entry.message.action.type === type)
				.length;
		const blur = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

		try {
			// Cancelled with Esc → nothing is made, and the screen stays where it is.
			const before = received.length;
			await tab('checkout-api/main').dragTo(tab('store-front/main'));
			await page.getByRole('form', { name: 'Name this group' }).waitFor({ timeout: 5000 });
			await page.getByRole('button', { name: 'pink' }).focus();
			await page.keyboard.press('Escape');
			await page.getByRole('form', { name: 'Name this group' }).waitFor({ state: 'detached' });
			expect(sentSince(before, 'create_group')).toBe(0);
			expect(sentSince(before, 'switch_view')).toBe(0);
			expect(store.state.view).toEqual(view);

			await tab('checkout-api/main').dragTo(tab('store-front/main'));
			const name = page.getByRole('textbox', { name: 'Name this group' });
			await name.fill('  ');
			expect(await page.getByRole('button', { name: 'Create group' }).isDisabled()).toBe(true);
			await name.fill('shop');
			await page.getByRole('button', { name: 'pink' }).click();
			await name.press('Enter');
			await waitUntil(() => store.state.groups.length === 1);
			expect(store.state.groups[0]).toMatchObject({
				name: 'shop',
				color: 'pink',
				refs: ['store-front/main', 'checkout-api/main'],
			});

			const chip = page.locator('.vo-gchip');
			await chip.waitFor({ timeout: 5000 });
			expect(await page.locator('.vo-tabs .vo-tab[data-ref]').count()).toBe(0);

			const barHeight = () =>
				page.locator('.vo-top').evaluate((bar) => bar.getBoundingClientRect().height);
			const closedHeight = await barHeight();
			await chip.click();
			await page.locator('.vo-gbox').waitFor({ timeout: 5000 });
			expect(await page.locator('.vo-gbox .vo-tab[data-ref]').count()).toBe(2);
			// Opening a group never moves the bar.
			expect(await barHeight()).toBe(closedHeight);

			// Esc closes the group, and only that; the next Esc goes up as ever.
			await blur();
			await page.keyboard.press('Escape');
			await waitUntil(() => store.state.openGroup === null);
			expect(store.state.view).toEqual(view);
			// The page has the closed bar before the next Esc reads it.
			await page.locator('.vo-gchip').waitFor({ timeout: 5000 });
			await page.keyboard.press('Escape');
			await waitUntil(() => store.state.view.kind === 'active');

			await page.locator('.vo-gchip').click({ button: 'right' });
			await page.getByRole('menu', { name: 'shop' }).waitFor({ timeout: 5000 });
			await page.getByRole('menuitem', { name: 'Ungroup' }).click();
			await waitUntil(() => store.state.groups.length === 0);
			await tab('store-front/main').waitFor({ timeout: 5000 });
		} finally {
			clearGroups();
			store.dispatch({ type: 'open_group', id: null });
			await context.close();
		}
	}, 30_000);

	it("menus: a tab's starts a group with another, a group's renames and recolours it, a tab dropped on a chip joins; Esc closes only the menu; a group open in one tab is open in the other", async () => {
		const worktrees = Object.values(store.state.sessions).map(
			({ ref, label, branch, cwd, dirs, isPinned }) => ({
				ref,
				label,
				branch,
				cwd,
				dirs,
				isPinned,
			}),
		);
		store.dispatch({ type: 'worktrees', worktrees: [...worktrees, createWorktree('admin/main')] });
		store.dispatch({ type: 'activate', ref: 'admin/main' });
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		const view = store.state.view;
		const first = await signIn();
		const second = await signIn();
		const { page } = first;
		await takeMainScreen(page);

		try {
			await page.locator('.vo-tab[data-ref="store-front/main"]').click({ button: 'right' });
			await page.getByRole('menu').waitFor({ timeout: 5000 });
			await page.keyboard.press('Escape');
			await page.getByRole('menu').waitFor({ state: 'detached' });
			expect(store.state.view).toEqual(view);

			// Esc from the partner list gives the focus back to the tab.
			const storeTab = page.locator('.vo-tab[data-ref="store-front/main"]');
			await storeTab.focus();
			// What the Menu key sends: a contextmenu at 0,0 on the focused tab.
			await storeTab.dispatchEvent('contextmenu', { clientX: 0, clientY: 0, bubbles: true });
			await page.getByRole('menuitem', { name: 'New group with…' }).press('Enter');
			await page.getByRole('menu', { name: 'New group with' }).waitFor({ timeout: 5000 });
			await page.keyboard.press('Escape');
			await page.getByRole('menu').waitFor({ state: 'detached' });
			expect(await storeTab.evaluate((element) => element === document.activeElement)).toBe(true);

			await storeTab.click({ button: 'right' });
			await page.getByRole('menuitem', { name: 'New group with…' }).click();
			await page.getByRole('menuitem', { name: 'checkout-api/main' }).click();
			await page.getByRole('textbox', { name: 'Name this group' }).fill('both');
			await page.getByRole('button', { name: 'Create group' }).click();
			await waitUntil(() => store.state.groups.length === 1);

			// The third tab dropped on the chip's middle joins it.
			await page.locator('.vo-tab[data-ref="admin/main"]').dragTo(page.locator('.vo-gchip'));
			await waitUntil(() => store.state.groups[0]?.refs.length === 3);

			await page.locator('.vo-gchip').click({ button: 'right' });
			await page.getByRole('button', { name: 'sand' }).click();
			await waitUntil(() => store.state.groups[0]?.color === 'sand');
			await page.getByRole('menuitem', { name: 'Rename…' }).click();
			await page.getByRole('textbox', { name: 'Rename group' }).fill('all three');
			await page
				.getByRole('form', { name: 'Rename group' })
				.getByRole('button', { name: 'Rename' })
				.click();
			await waitUntil(() => store.state.groups[0]?.name === 'all three');

			await page.locator('.vo-gchip').click();
			await second.page.locator('.vo-gbox').waitFor({ timeout: 5000 });
			await takeMainScreen(second.page);
			await second.page.getByRole('button', { name: 'Close all three' }).last().click();
			await page.locator('.vo-gchip').waitFor({ timeout: 5000 });
		} finally {
			clearGroups();
			store.dispatch({ type: 'open_group', id: null });
			store.dispatch({ type: 'deactivate', ref: 'admin/main' });
			store.dispatch({ type: 'worktrees', worktrees });
			await first.context.close();
			await second.context.close();
		}
	}, 30_000);

	it('a narrow window (390, loaded wide): a long press opens the menu and its tap does nothing else; a press that moves does not; a tap opens; an open group fits the width', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'active' } });
		store.dispatch({
			type: 'create_group',
			refs: ['store-front/main', 'checkout-api/main'],
			name: 'store and checkout together',
			color: 'violet',
		});
		// Loaded wide, then narrowed: the desktop arrangement at 390. A page that opens that narrow is
		// a phone, and gets the phone's own layout (the phone block).
		const context = await browser.newContext({ permissions: ['microphone'], hasTouch: true });
		const page = await context.newPage();
		watchErrors(page);

		try {
			await page.goto(`http://localhost:${gateway.port}/login?token=${TOKEN}`);
			await page.goto(`http://localhost:${gateway.port}/voice`);
			await page.setViewportSize({ width: 390, height: 844 });
			const chip = page.locator('.vo-gchip');
			await chip.waitFor({ timeout: 5000 });
			const box = await chip.boundingBox();
			const x = (box?.x ?? 0) + 10;
			const y = (box?.y ?? 0) + 10;
			const touch = (type: string, dx = 0) =>
				chip.dispatchEvent(type, {
					pointerType: 'touch',
					isPrimary: true,
					clientX: x + dx,
					clientY: y,
				});

			// A press that moves is a scroll or a drag: no menu.
			await touch('pointerdown');
			await touch('pointermove', 30);
			await page.waitForTimeout(650);
			await touch('pointerup', 30);
			expect(await page.getByRole('menu').count()).toBe(0);

			await touch('pointerdown');
			await page.waitForTimeout(650);
			await touch('pointerup');
			await page.getByRole('menu').waitFor({ timeout: 5000 });
			// Pressed near the right edge, the menu opens leftwards enough to stay on screen.
			const menuBox = await page.getByRole('menu').boundingBox();
			expect(x + 260).toBeGreaterThan(390);
			expect((menuBox?.x ?? 0) + (menuBox?.width ?? 0)).toBeLessThanOrEqual(390 - 8);
			const beforeClick = received.length;
			await chip.dispatchEvent('click');
			// The tap that ends a long press does nothing else: no open_group goes out.
			await page.waitForTimeout(300);
			expect(
				received
					.slice(beforeClick)
					.some(
						(entry) =>
							entry.message.type === 'action' && entry.message.action.type === 'open_group',
					),
			).toBe(false);
			expect(store.state.openGroup).toBeNull();
			await page.keyboard.press('Escape');

			await chip.tap();
			await page.locator('.vo-gbox').waitFor({ timeout: 5000 });
			expect(await page.getByRole('menu').count()).toBe(0);
			expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
		} finally {
			clearGroups();
			store.dispatch({ type: 'open_group', id: null });
			await context.close();
		}
	}, 30_000);

	it('Home lists a group first, in its colour; Open group › opens it in the bar with its first member on screen; the menu on its head renames it', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'active' } });
		store.dispatch({
			type: 'create_group',
			refs: ['store-front/main', 'checkout-api/main'],
			name: 'Work',
			color: 'teal',
		});
		const { context, page } = await signIn();

		try {
			const section = page.locator('.ws-home-group[data-group="g1"]');
			await section.waitFor({ timeout: 5000 });
			expect(await section.getAttribute('data-color')).toBe('teal');
			expect(
				await section
					.locator('.ws-home-row')
					.evaluateAll((rows) => rows.map((row) => row.getAttribute('data-ref'))),
			).toEqual(['store-front/main', 'checkout-api/main']);
			// Its members are listed once: not again under their projects.
			expect(await page.locator('.ws-home-row[data-ref="store-front/main"]').count()).toBe(1);

			await section.locator('.ws-home-ghead').click({ button: 'right' });
			await page.getByRole('menuitem', { name: 'Rename…' }).click();
			await page.getByRole('textbox', { name: 'Rename group' }).fill('Day job');
			await page.getByRole('textbox', { name: 'Rename group' }).press('Enter');
			await waitUntil(() => store.state.groups[0]?.name === 'Day job');

			await section.getByRole('button', { name: /^Day job.*Open group ›$/ }).click();
			await waitUntil(() => store.state.openGroup === 'g1');
			await waitUntil(
				() => store.state.view.kind === 'session' && store.state.view.ref === 'store-front/main',
			);
			await page.locator('.vo-gbox[data-group="g1"]').waitFor({ timeout: 5000 });
			expect(await page.locator('.vo-gbox .vo-tab[data-ref]').count()).toBe(2);
		} finally {
			clearGroups();
			store.dispatch({ type: 'open_group', id: null });
			store.dispatch({ type: 'switch_view', view: { kind: 'active' } });
			await context.close();
		}
	}, 30_000);

	it('a tab dragged out of an open group lands beside it, loose; a group left with one dissolves back into a tab', async () => {
		const worktrees = Object.values(store.state.sessions).map(
			({ ref, label, branch, cwd, dirs, isPinned }) => ({
				ref,
				label,
				branch,
				cwd,
				dirs,
				isPinned,
			}),
		);
		store.dispatch({ type: 'worktrees', worktrees: [...worktrees, createWorktree('admin/main')] });
		store.dispatch({ type: 'activate', ref: 'admin/main' });
		store.dispatch({ type: 'switch_view', view: { kind: 'active' } });
		store.dispatch({
			type: 'create_group',
			refs: ['store-front/main', 'checkout-api/main'],
			name: 'Work',
			color: 'blue',
		});
		store.dispatch({ type: 'join_group', id: 'g1', ref: 'admin/main' });
		const { context, page } = await signIn();

		try {
			await page.locator('.vo-gchip').waitFor({ timeout: 5000 });
			await page.locator('.vo-gchip').click({ button: 'right' });
			await page.getByRole('menuitem', { name: 'Open' }).click();
			await page.locator('.vo-gbox').waitFor({ timeout: 5000 });
			await page.keyboard.press('Escape');
			await waitUntil(() => store.state.openGroup === null);

			// Right-click a member: Take out of Work.
			await page.locator('.vo-gchip').click();
			await page.locator('.vo-gbox .vo-tab[data-ref="admin/main"]').click({ button: 'right' });
			await page.getByRole('menuitem', { name: 'Take out of Work' }).click();
			await waitUntil(() => store.state.groups[0]?.refs.length === 2);
			expect(store.state.active.indexOf('admin/main')).toBeGreaterThan(
				store.state.active.indexOf('checkout-api/main'),
			);

			// Deactivating one of the last two dissolves the group: the other is a plain tab again.
			store.dispatch({ type: 'deactivate', ref: 'checkout-api/main' });
			await waitUntil(() => store.state.groups.length === 0);
			await page.locator('.vo-gchip').waitFor({ state: 'detached', timeout: 5000 });
			await page.locator('.vo-tab[data-ref="store-front/main"]').waitFor({ timeout: 5000 });
		} finally {
			clearGroups();
			store.dispatch({ type: 'open_group', id: null });
			store.dispatch({ type: 'activate', ref: 'checkout-api/main' });
			store.dispatch({ type: 'deactivate', ref: 'admin/main' });
			store.dispatch({ type: 'worktrees', worktrees });
			store.dispatch({ type: 'switch_view', view: { kind: 'active' } });
			await context.close();
		}
	}, 30_000);

	it("a dev server's logs from its row: crew's lines, a tab per server, Copy, crew's refusal; following stops when it closes", async () => {
		store.dispatch({
			type: 'dev_servers',
			ref: 'store-front/main',
			isSettled: true,
			servers: [
				{ name: 'web', port: 4120, url: 'http://localhost:4120', state: 'running', detail: null },
				{ name: 'api', port: 4121, url: null, state: 'died', detail: null },
			],
		});
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		const view = store.state.view;
		const { context, page } = await signIn();
		await context.grantPermissions(['clipboard-read', 'clipboard-write']);
		const reads = () => crew.calls.filter((call) => call.command.type === 'dev_logs');
		crew.setDevLogs('worker', { refuse: 'no dev server worker in store-front/main' });
		// Released in finally too: a failure while web is held must not hang the tests after it.
		let release = () => {};

		try {
			await page.getByRole('button', { name: 'api logs' }).click();
			const dialog = page.getByRole('dialog', { name: 'dev server logs' });
			await dialog.getByText('$ api').waitFor({ timeout: 5000 });
			expect(reads().at(-1)).toEqual({
				machine: 'local',
				command: { type: 'dev_logs', ref: 'store-front/main', server: 'api', lines: 200 },
			});

			await dialog.getByRole('button', { name: 'Copy' }).click();
			await dialog.getByRole('button', { name: 'Copied' }).waitFor({ timeout: 5000 });
			expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
				'$ api\nlistening\nGET / 200 4 ms',
			);

			// The other server is a tab away. While its first read is still out, api's lines are not
			// shown under it.
			release = crew.holdDevLogs('web');
			await dialog.getByRole('tab', { name: 'web' }).click();
			await dialog.getByText('Reading the log…').waitFor({ timeout: 5000 });
			expect(await dialog.getByText('$ api').count()).toBe(0);
			release();
			await dialog.getByText('$ web').waitFor({ timeout: 5000 });

			// A restart empties crew's list for a moment: the window stays, with both tabs.
			store.dispatch({
				type: 'dev_servers',
				ref: 'store-front/main',
				isSettled: false,
				servers: [],
			});
			await Bun.sleep(300);
			expect(await dialog.getByRole('tab').allInnerTexts()).toEqual(['web', 'api']);
			store.dispatch({
				type: 'dev_servers',
				ref: 'store-front/main',
				isSettled: true,
				servers: [
					{ name: 'web', port: 4120, url: 'http://localhost:4120', state: 'running', detail: null },
					{ name: 'api', port: 4121, url: null, state: 'died', detail: null },
				],
			});

			// Following reads again every 2 s; closed, nothing more is asked.
			const followed = reads().length;
			await waitUntil(() => reads().length > followed, 4000);
			await page.keyboard.press('Escape');
			await dialog.waitFor({ state: 'detached', timeout: 5000 });
			expect(store.state.view).toEqual(view);
			const closed = reads().length;
			await Bun.sleep(2500);
			expect(reads().length).toBe(closed);

			// A server that has printed nothing yet says so; there is nothing to copy.
			crew.setDevLogs('api', []);
			await page.getByRole('button', { name: 'api logs' }).click();
			await dialog.getByText('No output yet.').waitFor({ timeout: 5000 });
			expect(await dialog.getByRole('button', { name: 'Copy' }).isDisabled()).toBe(true);
			await dialog.getByRole('button', { name: 'Close' }).click();
			await dialog.waitFor({ state: 'detached', timeout: 5000 });

			// crew's refusal says why; paused, it is not asked again.
			store.dispatch({
				type: 'dev_servers',
				ref: 'store-front/main',
				isSettled: true,
				servers: [{ name: 'worker', port: 0, url: null, state: 'died', detail: null }],
			});
			await page.getByRole('button', { name: 'worker logs' }).click();
			await dialog.getByText('no dev server worker in store-front/main').waitFor({ timeout: 5000 });
			expect(await dialog.getByRole('button', { name: 'Copy' }).isDisabled()).toBe(true);
			await dialog.getByRole('button', { name: 'Pause' }).click();
			const paused = reads().length;
			await Bun.sleep(2500);
			expect(reads().length).toBe(paused);
		} finally {
			release();
			crew.setDevLogs('worker', null);
			crew.setDevLogs('api', null);
			store.dispatch({
				type: 'dev_servers',
				ref: 'store-front/main',
				isSettled: true,
				servers: [],
			});
			await context.close();
		}
	}, 25_000);

	it('typed command → sent as an utterance; the chip shows this session for plain text, Voice OS when addressed to another', async () => {
		const { context, page } = await signIn();
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		const input = page.getByLabel('Say or type a command');
		await input.fill('run the tests');
		expect(await page.locator('.route').innerText()).toBe('→ store-front/main');
		// Addressed to another session: not this Claude's input, Voice OS routes it.
		await input.fill('checkout-api/main, run the tests');
		expect(await page.locator('.route').innerText()).toBe('→ Voice OS');
		await input.press('Enter');

		await waitUntil(() => received.some((entry) => entry.message.type === 'utterance'));
		expect(
			received.some(
				(entry) =>
					entry.message.type === 'utterance' &&
					entry.message.text === 'checkout-api/main, run the tests',
			),
		).toBe(true);
		await context.close();
	}, 20_000);

	const listFromClient = (client: string, type: string) =>
		received.filter((entry) => entry.client === client && entry.message.type === type);

	const openMicTab = async (): Promise<MicTab> => {
		const context = await browser.newContext({ permissions: ['microphone'] });
		await context.addInitScript(() => {
			const probe = window as unknown as {
				__gum: number;
				__echo: unknown[];
				__streams: MediaStream[];
			};
			probe.__gum = 0;
			probe.__echo = [];
			probe.__streams = [];
			const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);

			navigator.mediaDevices.getUserMedia = (constraints) => {
				probe.__gum++;
				probe.__echo.push(
					typeof constraints?.audio === 'object' ? constraints.audio.echoCancellation : null,
				);

				return getUserMedia(constraints).then((stream) => {
					probe.__streams.push(stream);

					return stream;
				});
			};
		});
		const page = await context.newPage();
		watchErrors(page);
		await page.goto(`http://localhost:${gateway.port}/login?token=${TOKEN}`);
		await page.goto(`http://localhost:${gateway.port}/voice`);
		await page.waitForSelector('.vo-top');
		const before = received.length;
		await page.locator('body').click();
		await page.keyboard.press('Escape');
		// The page's client id is whatever sent its first message.
		await waitUntil(() => received.length > before);

		return { context, page, client: received.at(-1)?.client ?? '' };
	};

	it('hold Space → ptt_start carries the device rate, ~100 ms frames at that rate, one ptt_stop after the tail', async () => {
		const { context, page, client } = await openMicTab();
		const firstChunk = audioChunks.length;
		await page.keyboard.down('Space');
		await Bun.sleep(1200);
		await page.keyboard.up('Space');
		await waitUntil(() => listFromClient(client, 'ptt_stop').length === 1);
		await Bun.sleep(300);

		const starts = listFromClient(client, 'ptt_start');
		expect(starts).toHaveLength(1);
		expect(listFromClient(client, 'ptt_stop')).toHaveLength(1);
		const rate = (starts[0]!.message as { sampleRate?: number }).sampleRate ?? 0;
		expect(rate).toBeGreaterThanOrEqual(16000);
		const frames = audioChunks.slice(firstChunk);
		expect(frames.length).toBeGreaterThan(8);
		// A live frame is ~100 ms at the device rate (flushed on 128-sample quanta).
		const frame = frames.at(-1) ?? 0;
		expect(frame).toBeGreaterThanOrEqual((rate / 10) * 2);
		expect(frame).toBeLessThan((rate / 10) * 2 + 256);
		await context.close();
	}, 20_000);

	it('mic stays open: the next press opens no new device, and a quick tap still carries the pre-roll and the tail', async () => {
		const { context, page, client } = await openMicTab();
		await page.keyboard.down('Space');
		await Bun.sleep(400);
		await page.keyboard.up('Space');
		await waitUntil(() => listFromClient(client, 'ptt_stop').length === 1);
		await Bun.sleep(600);

		const tapStart = audioChunks.length;
		await page.keyboard.down('Space');
		await page.keyboard.up('Space');
		await waitUntil(() => listFromClient(client, 'ptt_stop').length === 2);

		const rate =
			(listFromClient(client, 'ptt_start')[1]!.message as { sampleRate?: number }).sampleRate ?? 0;
		const bytes = audioChunks.slice(tapStart).reduce((total, chunk) => total + chunk, 0);
		// 300 ms before the press plus 250 ms after the release.
		expect(bytes / 2 / rate).toBeGreaterThan(0.45);
		expect(await page.evaluate(() => (window as unknown as { __gum: number }).__gum)).toBe(1);
		expect(listFromClient(client, 'ptt_start')).toHaveLength(2);
		await context.close();
	}, 20_000);

	it('a held press ends when the window loses focus, when the page is hidden, and on a Space key-up in the text box', async () => {
		const { context, page, client } = await openMicTab();
		await page.keyboard.down('Space');
		await waitUntil(() => listFromClient(client, 'ptt_start').length === 1);
		await page.evaluate(() => window.dispatchEvent(new Event('blur')));
		await waitUntil(() => listFromClient(client, 'ptt_stop').length === 1);
		await page.keyboard.up('Space');

		await page.keyboard.down('Space');
		await waitUntil(() => listFromClient(client, 'ptt_start').length === 2);
		await page.evaluate(() => {
			Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
			document.dispatchEvent(new Event('visibilitychange'));
			Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
		});
		await waitUntil(() => listFromClient(client, 'ptt_stop').length === 2);
		await page.keyboard.up('Space');

		// Focus moved into the input mid-press: its key-up still ends the press.
		await page.keyboard.down('Space');
		await waitUntil(() => listFromClient(client, 'ptt_start').length === 3);
		await page.locator('textarea').focus();
		await page.keyboard.up('Space');
		await waitUntil(() => listFromClient(client, 'ptt_stop').length === 3);
		expect(listFromClient(client, 'ptt_start')).toHaveLength(3);
		await context.close();
	}, 20_000);

	it('spoken replies off in Settings: the server stops speaking, listening carries on; back on', async () => {
		const { context, page, client } = await openMicTab();
		const other = await signIn();
		await takeMainScreen(page);
		await chooseMode(page, 'Hands-free');
		await waitUntil(() => listFromClient(client, 'listen_start').length === 1);
		store.dispatch({ type: 'switch_view', view: { kind: 'settings' } });
		const row = page.locator('[data-setting="speech"]');
		await row.waitFor({ timeout: 5000 });

		try {
			await row.getByRole('button', { name: 'Turn off' }).click();
			await waitUntil(() => store.state.speechOff);
			await row.getByText('Spoken replies are off').waitFor({ timeout: 5000 });
			// Only the replies: voice stays on and the tab keeps listening.
			expect(store.state.voiceOff).toBe(false);
			expect(listFromClient(client, 'listen_stop')).toHaveLength(0);

			await row.getByRole('button', { name: 'Turn on' }).click();
			await waitUntil(() => !store.state.speechOff);
		} finally {
			store.dispatch({ type: 'set_speech_off', speechOff: false });
			await chooseMode(page, 'Push to talk');
			await context.close();
			await other.context.close();
		}
	}, 20_000);

	it('voice off from the top bar → listening stops, "Voice" struck in the moment, no press, typing still sends; back on → listening again, the moment whole', async () => {
		const { context, page, client } = await openMicTab();
		const other = await signIn();
		await takeMainScreen(page);
		await chooseMode(page, 'Hands-free');
		await waitUntil(() => listFromClient(client, 'listen_start').length === 1);

		await page.locator('.vo-top').getByRole('button', { name: 'Mute voice' }).click();
		await waitUntil(() => store.state.voiceOff);
		await waitUntil(() => listFromClient(client, 'listen_stop').length === 1);
		await page.locator('.vo-moment .struck').waitFor({ timeout: 5000 });
		// Every tab showing Voice OS plays it; one loaded while voice is off does not.
		await other.page.locator('.vo-moment .struck').waitFor({ timeout: 5000 });
		await other.page.reload();
		await other.page.waitForSelector('.vo-top');
		await Bun.sleep(800);
		expect(await other.page.locator('.vo-moment').count()).toBe(0);
		expect(
			await other.page.locator('.vo-top').getByRole('button', { name: 'Turn voice on' }).count(),
		).toBe(1);
		await other.context.close();
		// The reloaded tab took the main screen and keeps it once closed (a tab, not a connection): this
		// one is used here again.
		await takeMainScreen(page);
		await page.locator('.vo-bar').getByRole('button', { name: 'Turn voice on' }).waitFor();
		expect(await page.getByRole('button', { name: 'Listening mode' }).count()).toBe(0);

		await page.locator('body').click();
		await page.keyboard.down('Space');
		await Bun.sleep(200);
		await page.keyboard.up('Space');
		await Bun.sleep(300);
		expect(listFromClient(client, 'ptt_start')).toHaveLength(0);
		expect(listFromClient(client, 'listen_start')).toHaveLength(1);

		const field = page.getByRole('textbox', { name: 'Say or type a command' });
		await field.fill('what is running');
		await field.press('Enter');
		await waitUntil(() =>
			received.some(
				(entry) => entry.message.type === 'utterance' && entry.message.text === 'what is running',
			),
		);

		await page.locator('.vo-top').getByRole('button', { name: 'Turn voice on' }).click();
		await waitUntil(() => !store.state.voiceOff);
		// The tab comes back in the mode it had.
		await waitUntil(() => listFromClient(client, 'listen_start').length === 2);
		expect(await readMode(page)).toBe('hands-free');
		await page.locator('.vo-moment').waitFor({ timeout: 5000 });
		expect(await page.locator('.vo-moment .struck').count()).toBe(0);
		await context.close();
	}, 20_000);

	it('push to talk, voice off → the device let go (the recording light out), Space starts nothing; back on → Space talks again', async () => {
		const { context, page, client } = await openMicTab();

		const hold = async () => {
			await page.locator('body').click();
			await page.keyboard.down('Space');
			await Bun.sleep(200);
			await page.keyboard.up('Space');
		};

		await hold();
		await waitUntil(() => listFromClient(client, 'ptt_start').length === 1);

		await page.locator('.vo-top').getByRole('button', { name: 'Mute voice' }).click();
		await page.waitForFunction(
			() =>
				(window as unknown as { __streams: MediaStream[] }).__streams.every((stream) =>
					stream.getTracks().every((track) => track.readyState === 'ended'),
				),
			null,
			{ timeout: 5000 },
		);
		await hold();
		await Bun.sleep(300);
		expect(listFromClient(client, 'ptt_start')).toHaveLength(1);

		await page.locator('.vo-top').getByRole('button', { name: 'Turn voice on' }).click();
		await waitUntil(() => !store.state.voiceOff);
		await hold();
		await waitUntil(() => listFromClient(client, 'ptt_start').length === 2);
		await context.close();
	}, 20_000);

	it('hands-free chosen → echo-cancelled mic, listen_start at the device rate with the mode, audio with no key held; Space starts no press; push to talk → listen_stop', async () => {
		const { context, page, client } = await openMicTab();
		await chooseMode(page, 'Hands-free');
		await waitUntil(() => listFromClient(client, 'listen_start').length === 1);
		const firstChunk = audioChunks.length;
		await Bun.sleep(600);
		expect(audioChunks.length - firstChunk).toBeGreaterThan(3);
		expect(await readMode(page)).toBe('hands-free');
		const start = listFromClient(client, 'listen_start')[0]!.message as {
			sampleRate: number;
			mode: string;
		};
		expect(start.sampleRate).toBeGreaterThanOrEqual(16000);
		expect(start.mode).toBe('hands-free');
		expect(
			await page.evaluate(() => (window as unknown as { __echo: unknown[] }).__echo.at(-1)),
		).toBe(true);

		await page.locator('body').click();
		await page.keyboard.down('Space');
		await Bun.sleep(200);
		await page.keyboard.up('Space');
		await Bun.sleep(400);
		expect(listFromClient(client, 'ptt_start')).toHaveLength(0);

		await chooseMode(page, 'Push to talk');
		await waitUntil(() => listFromClient(client, 'listen_stop').length === 1);
		// Back to the raw mic for push-to-talk.
		await page.waitForFunction(
			() => (window as unknown as { __echo: unknown[] }).__echo.at(-1) === false,
			null,
			{ timeout: 5000 },
		);
		await context.close();
	}, 20_000);

	it('hands-free, then on demand from the menu → the stream reopens in the new mode', async () => {
		const { context, page, client } = await openMicTab();
		await chooseMode(page, 'Hands-free');
		await waitUntil(() => listFromClient(client, 'listen_start').length === 1);

		await chooseMode(page, 'On demand');
		await waitUntil(() => listFromClient(client, 'listen_start').length === 2);
		expect(listFromClient(client, 'listen_stop')).toHaveLength(1);
		expect((listFromClient(client, 'listen_start').at(-1)!.message as { mode: string }).mode).toBe(
			'on-demand',
		);
		expect(
			await page
				.getByRole('textbox', { name: 'Say or type a command' })
				.getAttribute('placeholder'),
		).toContain('Say “Voice OS”');
		await context.close();
	}, 20_000);

	it('server turns listening off (another tab took it) → back to push to talk; a reload of the tab keeps its own choice', async () => {
		const { context, page, client } = await openMicTab();
		await chooseMode(page, 'Hands-free');
		await waitUntil(() => listFromClient(client, 'listen_start').length === 1);
		const listListenStarts = () =>
			received.filter((entry) => entry.message.type === 'listen_start');
		const before = listListenStarts().length;
		await page.reload();
		await page.waitForSelector('.vo-top');
		await waitUntil(() => listListenStarts().length > before);
		const reloadedClient = listListenStarts().at(-1)?.client ?? '';
		expect(reloadedClient).not.toBe(client);

		gateway.send(reloadedClient, { type: 'listen_off', reason: 'listening moved to another tab' });
		await page.waitForFunction(
			(value) => document.querySelector('.mode-button')?.getAttribute('data-mode') === value,
			'push',
			{ timeout: 5000 },
		);
		await context.close();
	}, 20_000);

	it('the mode menu → opens on the chosen mode; arrows move, Enter picks, Esc closes back to the button, a click outside closes', async () => {
		const { context, page } = await openMicTab();
		const button = page.getByRole('button', { name: 'Listening mode' });
		const menu = page.getByRole('menu', { name: 'Listening mode' });

		await button.click();
		expect(await menu.getByRole('menuitemradio', { checked: true }).innerText()).toContain(
			'Push to talk',
		);
		expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-checked'))).toBe(
			'true',
		);
		await page.keyboard.press('ArrowDown');
		await page.keyboard.press('ArrowDown');
		await page.keyboard.press('ArrowDown');
		await page.keyboard.press('Enter');
		await menu.waitFor({ state: 'detached' });
		expect(await readMode(page)).toBe('dictation');

		await button.click();
		await page.keyboard.press('Escape');
		await menu.waitFor({ state: 'detached' });
		expect(await page.evaluate(() => document.activeElement?.className)).toContain('mode-button');

		await button.click();
		await page.locator('.vo-top').click();
		await menu.waitFor({ state: 'detached' });
		expect(await readMode(page)).toBe('dictation');
		await context.close();
	}, 20_000);

	it('the input grows with the words up to six lines, then scrolls; Shift+Enter is a new line, Enter sends', async () => {
		const { context, page, client } = await openMicTab();
		const field = page.getByRole('textbox', { name: 'Say or type a command' });
		const height = () => field.evaluate((element) => element.getBoundingClientRect().height);
		const oneLine = await height();

		await field.click();
		await page.keyboard.type('first line');
		await page.keyboard.press('Shift+Enter');
		await page.keyboard.type('second line');
		expect(await height()).toBeGreaterThan(oneLine);
		expect(await field.inputValue()).toBe('first line\nsecond line');

		await field.fill(Array.from({ length: 20 }, (_, index) => `line ${index}`).join('\n'));
		const capped = await height();
		expect(capped).toBeLessThan(oneLine * 8);
		expect(await field.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(
			true,
		);

		await field.fill('run the tests');
		await field.press('Enter');
		await waitUntil(() =>
			listFromClient(client, 'utterance').some(
				(entry) => (entry.message as { text: string }).text === 'run the tests',
			),
		);
		expect(await field.inputValue()).toBe('');
		await context.close();
	}, 20_000);

	it('text over the limit → not sent, kept in the field, and the page says why', async () => {
		const { context, page, client } = await openMicTab();
		const field = page.getByRole('textbox', { name: 'Say or type a command' });
		const sentBefore = listFromClient(client, 'utterance').length;
		const long = 'x'.repeat(20_001);

		await field.fill(long);
		await page
			.getByRole('alert')
			.filter({ hasText: 'Too long to send' })
			.waitFor({ timeout: 5000 });
		expect(await page.getByRole('alert').filter({ hasText: 'Too long' }).textContent()).toBe(
			'Too long to send: 20,001 of 20,000 characters',
		);

		await field.press('Enter');
		await Bun.sleep(200);

		expect(listFromClient(client, 'utterance')).toHaveLength(sentBefore);
		expect(await field.inputValue()).toBe(long);

		await field.fill('short again');
		expect(await page.getByRole('alert').filter({ hasText: 'Too long' }).count()).toBe(0);
		await context.close();
	}, 20_000);

	it('dictation → click the mic starts a dictation press; Send ends it; Space starts one too; the mode is kept across a reload', async () => {
		const { context, page, client } = await openMicTab();
		await chooseMode(page, 'Dictation');
		const mic = page.getByRole('button', { name: 'Start dictating' });

		await mic.click();
		await waitUntil(() => listFromClient(client, 'ptt_start').length === 1);
		expect(listFromClient(client, 'ptt_start')[0]!.message).toMatchObject({ dictation: true });
		// A pause is not an end: it keeps going until Send.
		await Bun.sleep(700);
		expect(listFromClient(client, 'ptt_stop')).toHaveLength(0);
		expect(await page.locator('.dictation-clock').isVisible()).toBe(true);
		expect(await page.locator('.route').innerText()).toBe('Stays in the box');

		await page.getByRole('button', { name: 'Send', exact: true }).click();
		await waitUntil(() => listFromClient(client, 'ptt_stop').length === 1);
		expect(await page.locator('.dictation-clock').count()).toBe(0);

		await page.locator('body').click();
		await page.keyboard.down('Space');
		await page.keyboard.up('Space');
		await waitUntil(() => listFromClient(client, 'ptt_start').length === 2);
		await Bun.sleep(400);
		// Space starts a dictation; letting go of it ends nothing.
		expect(listFromClient(client, 'ptt_stop')).toHaveLength(1);
		await page.getByRole('button', { name: 'Send the dictation' }).click();
		await waitUntil(() => listFromClient(client, 'ptt_stop').length === 2);

		await page.reload();
		await page.waitForSelector('.vo-top');
		expect(await readMode(page)).toBe('dictation');
		await context.close();
	}, 20_000);

	it('dictation discarded → nothing heard yet goes at once; with words, a second click confirms; ptt_cancel either way', async () => {
		const { context, page, client } = await openMicTab();
		await chooseMode(page, 'Dictation');
		const mic = page.getByRole('button', { name: 'Start dictating' });

		await mic.click();
		await waitUntil(() => listFromClient(client, 'ptt_start').length === 1);
		await page.getByRole('button', { name: 'Discard' }).click();
		await waitUntil(() => listFromClient(client, 'ptt_cancel').length === 1);

		await mic.click();
		await waitUntil(() => listFromClient(client, 'ptt_start').length === 2);
		store.dispatch({
			type: 'transcript',
			transcript: { text: 'so the retries should back off longer', isFinal: false, target: null },
		});
		const field = page.getByRole('textbox', { name: 'Say or type a command' });
		await page.waitForFunction(
			() =>
				document.querySelector<HTMLTextAreaElement>('footer textarea')?.value ===
				'so the retries should back off longer',
		);
		expect(await field.getAttribute('readonly')).not.toBeNull();

		await page.getByRole('button', { name: 'Discard' }).click();
		await page.getByRole('button', { name: 'Discard all?' }).waitFor();
		expect(listFromClient(client, 'ptt_cancel')).toHaveLength(1);
		await page.getByRole('button', { name: 'Discard all?' }).click();
		await waitUntil(() => listFromClient(client, 'ptt_cancel').length === 2);
		store.dispatch({ type: 'transcript', transcript: null });
		await context.close();
	}, 20_000);

	it('a dictation with nowhere to go comes back into the input, to send from there', async () => {
		const { context, page, client } = await openMicTab();
		gateway.send(client, {
			type: 'dictation_kept',
			text: 'the whole brain dump',
			reason: 'no session on screen',
		});
		await page.waitForFunction(
			() =>
				document.querySelector<HTMLTextAreaElement>('footer textarea')?.value ===
				'the whole brain dump',
		);
		await context.close();
	}, 20_000);

	it('words kept while something is typed → appended after it, the typed words first', async () => {
		const { context, page, client } = await openMicTab();
		const field = page.getByRole('textbox', { name: 'Say or type a command' });
		await field.fill('check the retries');
		gateway.send(client, {
			type: 'dictation_kept',
			text: 'and the backoff test',
			reason: 'the press reached its limit',
		});
		await page.waitForFunction(
			() =>
				document.querySelector<HTMLTextAreaElement>('footer textarea')?.value ===
				'check the retries and the backoff test',
		);
		await context.close();
	}, 20_000);

	it('a dictation survives leaving the page: blur and a hidden page send no ptt_stop', async () => {
		const { context, page, client } = await openMicTab();
		await chooseMode(page, 'Dictation');
		await page.getByRole('button', { name: 'Start dictating' }).click();
		await waitUntil(() => listFromClient(client, 'ptt_start').length === 1);

		await page.evaluate(() => {
			window.dispatchEvent(new Event('blur'));
			Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
			document.dispatchEvent(new Event('visibilitychange'));
			Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
		});
		await Bun.sleep(500);
		expect(listFromClient(client, 'ptt_stop')).toHaveLength(0);
		expect(await page.locator('.dictation-clock').isVisible()).toBe(true);

		await page.getByRole('button', { name: 'Send', exact: true }).click();
		await waitUntil(() => listFromClient(client, 'ptt_stop').length === 1);
		await context.close();
	}, 20_000);

	it('on demand turned on by voice (listen_on) → the menu shows it and the mic streams in that mode; a call shows "listening to you"', async () => {
		const { context, page, client } = await openMicTab();
		const before = listFromClient(client, 'listen_start').length;

		gateway.send(client, { type: 'listen_on', mode: 'on-demand' });
		await page.waitForFunction(
			(value) => document.querySelector('.mode-button')?.getAttribute('data-mode') === value,
			'on-demand',
			{ timeout: 5000 },
		);
		await waitUntil(() => listFromClient(client, 'listen_start').length === before + 1);
		expect((listFromClient(client, 'listen_start').at(-1)!.message as { mode: string }).mode).toBe(
			'on-demand',
		);
		const input = page.getByRole('textbox', { name: 'Say or type a command' });
		expect(await input.getAttribute('placeholder')).toContain('Say “Voice OS”');

		gateway.send(client, { type: 'listen_state', isAwake: true });
		await page.waitForFunction(
			(text) =>
				document
					.querySelector<HTMLTextAreaElement>('footer textarea')
					?.placeholder.includes(text) === true,
			'Listening to you',
			{ timeout: 5000 },
		);
		gateway.send(client, { type: 'listen_state', isAwake: false });
		await page.waitForFunction(
			(text) =>
				document
					.querySelector<HTMLTextAreaElement>('footer textarea')
					?.placeholder.includes(text) === true,
			'Say “Voice OS”',
			{ timeout: 5000 },
		);

		gateway.send(client, { type: 'listen_off', reason: 'turned off by voice' });
		await page.waitForFunction(
			(value) => document.querySelector('.mode-button')?.getAttribute('data-mode') === value,
			'push',
			{ timeout: 5000 },
		);
		await context.close();
	}, 20_000);

	it('compacting → a moving bar with the time at the end of the stream; gone when it ends', async () => {
		const { context, page } = await signIn();
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		store.dispatch({ type: 'compacting', ref: 'store-front/main', isCompacting: true });
		const bar = page.getByRole('status', { name: 'compacting context' });
		await bar.getByText('Compacting context…').waitFor({ timeout: 5000 });
		expect(await bar.locator('.bar.indeterminate i').count()).toBe(1);

		store.dispatch({ type: 'compacting', ref: 'store-front/main', isCompacting: false });
		await bar.waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	}, 20_000);

	it('the setup session never shows in Voice OS: no tab, no row, no screen; a worktree session has its dev servers', async () => {
		const { context, page } = await signIn();
		store.dispatch({ type: 'switch_view', view: { kind: 'active' } });
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'setup' } });
		await page.locator('section[aria-label="Home"]').waitFor({ timeout: 5000 });
		expect(await page.locator('[data-ref="setup"]').count()).toBe(0);

		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		await page.locator('section[aria-label="dev servers"]').waitFor({ timeout: 5000 });
		await context.close();
	}, 20_000);

	it('a held /clear → a confirm sheet; Keep it declines it, Compact approves it', async () => {
		const { context, page } = await signIn();
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		await ensureIdle('store-front/main');
		const listCommandAnswers = () =>
			received.flatMap((entry) =>
				entry.message.type === 'action' && entry.message.action.type === 'answer_command'
					? [entry.message.action]
					: [],
			);

		store.dispatch({ type: 'send', ref: 'store-front/main', text: '/clear' });
		const card = page.locator('section[aria-label="confirm"]');
		await card.getByText('Clear the conversation?').waitFor({ timeout: 5000 });
		// The bare command says nothing the title does not: not shown again.
		expect(await card.locator('.sh-quote').count()).toBe(0);
		await card.getByRole('button', { name: 'Keep it', exact: true }).click();
		await card.waitFor({ state: 'detached', timeout: 5000 });
		await page.getByText('Cancelled /clear.').waitFor({ timeout: 5000 });

		store.dispatch({ type: 'send', ref: 'store-front/main', text: '/compact keep the notes' });
		await card.getByText('/compact keep the notes').waitFor({ timeout: 5000 });
		await card.getByRole('button', { name: 'Compact', exact: true }).click();
		await card.waitFor({ state: 'detached', timeout: 5000 });

		expect(listCommandAnswers().map((action) => action.isApproved)).toEqual([false, true]);
		expect(effects).toContain('worker_send');
		store.dispatch({ type: 'turn_ended', ref: 'store-front/main', costUsd: 0, text: '' });
		await context.close();
	}, 20_000);

	it('sub-agents → a panel row with type, description and step; gone when it ends; the Stop button stays put', async () => {
		const { context, page } = await signIn();
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'checkout-api/main' } });
		await ensureIdle('checkout-api/main');
		store.dispatch({ type: 'send', ref: 'checkout-api/main', text: 'look around' });
		const stop = page.getByRole('button', { name: /Stop turn/ });
		await stop.waitFor({ timeout: 5000 });
		const stopBefore = await stop.boundingBox();

		store.dispatch({
			type: 'subagent_started',
			ref: 'checkout-api/main',
			taskId: 'ui-t1',
			agentType: 'Explore',
			description: 'Find the retry code',
			isBackground: false,
		});
		store.dispatch({
			type: 'subagent_step',
			ref: 'checkout-api/main',
			taskId: 'ui-t1',
			step: 'read src/retry.ts',
		});
		const panel = page.locator('section[aria-label="sub-agents"]');
		await panel.getByText('▸ read src/retry.ts').waitFor({ timeout: 5000 });
		expect(await panel.getByText('Explore').isVisible()).toBe(true);
		expect(await panel.getByText('Find the retry code').isVisible()).toBe(true);
		expect((await stop.boundingBox())?.y).toBe(stopBefore?.y);

		store.dispatch({ type: 'subagent_ended', ref: 'checkout-api/main', taskId: 'ui-t1' });
		await panel.waitFor({ state: 'detached', timeout: 5000 });
		store.dispatch({ type: 'turn_ended', ref: 'checkout-api/main', costUsd: 0, text: '' });
		await context.close();
	}, 20_000);

	it("a sub-agent → its Agent row and its card open its transcript, live; Esc closes only it; Space there doesn't talk", async () => {
		const { context, page } = await signIn();
		const ref = 'checkout-api/main';
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref } });
		await ensureIdle(ref);
		store.dispatch({ type: 'send', ref, text: 'find the retry code' });
		store.dispatch({
			type: 'tool',
			ref,
			name: 'Agent',
			summary: 'start a subagent: Find the retry code',
			toolUseId: 'ui-toolu',
		});
		store.dispatch({
			type: 'subagent_started',
			ref,
			taskId: 'ui-t2',
			agentType: 'Explore',
			description: 'Find the retry code',
			isBackground: false,
			toolUseId: 'ui-toolu',
		});
		store.dispatch({
			type: 'subagent_item',
			ref,
			taskId: 'ui-t2',
			item: { kind: 'tool', name: 'Read', summary: 'read src/retry.ts' },
		});

		await page.getByRole('button', { name: /start a subagent: Find the retry code/ }).click();
		const dialog = page.getByRole('dialog', { name: 'sub-agent transcript' });
		await dialog.getByText('read src/retry.ts').waitFor({ timeout: 5000 });
		expect(await dialog.getByText(/running/).isVisible()).toBe(true);

		// Live: a line said while it is open appears there.
		store.dispatch({
			type: 'subagent_item',
			ref,
			taskId: 'ui-t2',
			item: { kind: 'text', text: 'The backoff lives in src/retry.ts.' },
		});
		await dialog.getByText('The backoff lives in src/retry.ts.').waitFor({ timeout: 5000 });

		// Space on the focused Close is the dialog's: it closes it, and never talks.
		const talksBefore = received.filter((entry) => entry.message.type === 'ptt_start').length;
		expect(
			await dialog
				.getByRole('button', { name: 'Close' })
				.evaluate((el) => el === document.activeElement),
		).toBe(true);
		await page.keyboard.down('Space');
		await Bun.sleep(300);
		await page.keyboard.up('Space');
		await dialog.waitFor({ state: 'detached', timeout: 5000 });
		expect(received.filter((entry) => entry.message.type === 'ptt_start')).toHaveLength(
			talksBefore,
		);

		await page.getByRole('button', { name: /start a subagent: Find the retry code/ }).click();
		await dialog.waitFor({ timeout: 5000 });
		await page.keyboard.press('Escape');
		await dialog.waitFor({ state: 'detached', timeout: 5000 });
		// The page's own Esc would go up a level: given time to arrive, the screen stays.
		await Bun.sleep(300);
		expect(store.state.view).toMatchObject({ kind: 'session', ref });

		// Open, then away to another session and back: it does not open again by itself.
		await page.getByRole('button', { name: /start a subagent: Find the retry code/ }).click();
		await dialog.waitFor({ timeout: 5000 });
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		await dialog.waitFor({ state: 'detached', timeout: 5000 });
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref } });
		await page
			.getByRole('button', { name: /start a subagent: Find the retry code/ })
			.waitFor({ timeout: 5000 });
		expect(await dialog.count()).toBe(0);

		// Ended: the card is gone, the row still opens it, now with its report.
		await page.locator('section[aria-label="sub-agents"]').getByRole('button').click();
		await dialog.waitFor({ timeout: 5000 });
		await page.keyboard.press('Escape');
		store.dispatch({ type: 'subagent_ended', ref, taskId: 'ui-t2' });
		await page.getByRole('button', { name: /start a subagent: Find the retry code/ }).click();
		await dialog.getByRole('region', { name: 'report' }).waitFor({ timeout: 5000 });
		expect(await dialog.getByText('done').isVisible()).toBe(true);
		await page.keyboard.press('Escape');

		store.dispatch({ type: 'turn_ended', ref, costUsd: 0, text: '' });
		await context.close();
	}, 20_000);

	it('long streams → each session opens at its end, stays there as lines arrive, and not once scrolled up', async () => {
		const { context, page } = await signIn();

		const fill = (ref: string, count: number) => {
			for (let index = 0; index < count; index++) {
				store.dispatch({ type: 'assistant_text', ref, text: `${ref} line ${index}` });
			}
		};

		// Past what a session keeps, so both lengths stop at the same cap.
		fill('store-front/main', 450);
		fill('checkout-api/main', 450);

		const stream = page.locator('.stream');
		const distanceFromEnd = () =>
			stream.evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight);

		const openAtEnd = async (ref: string) => {
			store.dispatch({ type: 'switch_view', view: { kind: 'session', ref } });
			await stream.getByText(`${ref} line 449`).waitFor({ timeout: 5000 });
			await page.waitForFunction(() => {
				const element = document.querySelector('.stream');

				return (
					element !== null && element.scrollHeight - element.scrollTop - element.clientHeight < 2
				);
			});
		};

		await openAtEnd('store-front/main');
		await openAtEnd('checkout-api/main');
		await openAtEnd('store-front/main');

		// At the cap the length no longer changes: the new line still comes into view.
		store.dispatch({ type: 'assistant_text', ref: 'store-front/main', text: 'the newest line' });
		await stream.getByText('the newest line').waitFor({ timeout: 5000 });
		await page.waitForFunction(() => {
			const element = document.querySelector('.stream');

			return (
				element !== null && element.scrollHeight - element.scrollTop - element.clientHeight < 2
			);
		});

		// Scrolled up to read: a new line does not pull them back down.
		await stream.evaluate((element) => {
			element.scrollTop = 0;
		});
		// The scroll event lands a frame later, as it does for a hand on the wheel.
		await Bun.sleep(100);
		store.dispatch({ type: 'assistant_text', ref: 'store-front/main', text: 'while reading' });
		await stream.getByText('while reading').waitFor({ timeout: 5000 });
		await Bun.sleep(100);

		expect(await stream.evaluate((element) => element.scrollTop)).toBe(0);
		expect(await distanceFromEnd()).toBeGreaterThan(100);
		await context.close();
	}, 30_000);

	it("Claude's Markdown renders; the developer's own words stay literal; an aside shows its answer", async () => {
		const { context, page } = await signIn();
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'checkout-api/main' } });
		store.dispatch({
			type: 'assistant_text',
			ref: 'checkout-api/main',
			text: '## Report\n\n| file | lines |\n| --- | --- |\n| retry.ts | 42 |\n\nSee [docs](https://example.com).',
		});
		const stream = page.locator('.stream');
		await stream.locator('table td', { hasText: 'retry.ts' }).waitFor({ timeout: 5000 });
		expect(await stream.locator('h2', { hasText: 'Report' }).isVisible()).toBe(true);
		expect(await stream.getByRole('link', { name: 'docs' }).getAttribute('target')).toBe('_blank');

		await ensureIdle('checkout-api/main');
		store.dispatch({ type: 'send', ref: 'checkout-api/main', text: 'make it **bold**' });
		await stream.getByText('› make it **bold**').waitFor({ timeout: 5000 });

		store.dispatch({ type: 'send', ref: 'checkout-api/main', text: 'which file?', aside: true });
		await stream.getByText('asking aside…').waitFor({ timeout: 5000 });
		const itemId =
			store.state.sessions['checkout-api/main']?.stream.find((item) => item.kind === 'aside')?.id ??
			'';
		store.dispatch({
			type: 'aside_settled',
			ref: 'checkout-api/main',
			itemId,
			question: 'which file?',
			status: 'answered',
			answer: 'The **retry** file.',
		});
		await stream.locator('.btw strong', { hasText: 'retry' }).waitFor({ timeout: 5000 });
		store.dispatch({ type: 'turn_ended', ref: 'checkout-api/main', costUsd: 0, text: '' });
		await context.close();
	}, 20_000);

	it('what a session shows: an image through /media, a doc card', async () => {
		const { context, page } = await signIn();
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		const name = `${'c'.repeat(32)}.png`;
		store.dispatch({ type: 'image', ref: 'store-front/main', name, alt: 'login page' });
		store.dispatch({
			type: 'doc',
			ref: 'store-front/main',
			url: 'https://claude.ai/code/artifact/ui-doc',
			title: 'Retry plan',
		});
		const stream = page.locator('.stream');

		const image = stream.locator('.shown-image img[alt="login page"]').first();
		await image.waitFor({ state: 'attached', timeout: 5000 });
		expect(await image.getAttribute('src')).toBe(`/media?name=${name}`);
		const card = stream.locator('.doc-card', { hasText: 'Retry plan' }).first();
		expect(await card.getAttribute('href')).toBe('https://claude.ai/code/artifact/ui-doc');
		// Debug note 48: the link is as wide as its image, so a click beside it opens nothing.
		const link = await stream.locator('.shown-image').first().boundingBox();
		const row = await stream.boundingBox();
		expect(link && row ? link.width < row.width / 2 : false).toBe(true);
		await context.close();
	}, 20_000);

	it('"open the doc" where the browser blocks a new tab → a banner to tap, with the link', async () => {
		const { context, page } = await signIn(() => {
			window.open = () => null;
		});

		gateway.broadcast({
			type: 'open_url',
			url: 'https://claude.ai/code/artifact/ui-doc',
			title: 'Retry plan',
		});

		const banner = page.locator('.vo-notice a', { hasText: 'Open Retry plan' });
		await banner.waitFor({ timeout: 5000 });
		expect(await banner.getAttribute('href')).toBe('https://claude.ai/code/artifact/ui-doc');
		await context.close();
	}, 20_000);

	it('"open the doc" where the browser allows it → opened in a new tab, cut off from the cockpit', async () => {
		const { context, page } = await signIn(() => {
			const record = window as unknown as { opened: unknown[] };
			record.opened = [];
			window.open = ((url: string, target: string) => {
				const opened = { url, target, opener: 'cockpit' };
				record.opened.push(opened);

				return opened;
			}) as unknown as typeof window.open;
		});

		gateway.broadcast({
			type: 'open_url',
			url: 'https://claude.ai/code/artifact/ui-doc',
			title: 'Retry plan',
		});

		await page.waitForFunction(
			() => (window as unknown as { opened: unknown[] }).opened.length > 0,
			null,
			{
				timeout: 5000,
			},
		);
		expect(await page.evaluate(() => (window as unknown as { opened: unknown[] }).opened)).toEqual([
			{ url: 'https://claude.ai/code/artifact/ui-doc', target: '_blank', opener: null },
		]);
		expect(await page.locator('.vo-notice', { hasText: 'Open Retry plan' }).count()).toBe(0);
		await context.close();
	}, 20_000);

	it('an open permission docks above the voice bar, below the stream that stays on screen', async () => {
		const { context, page } = await signIn();
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		store.dispatch({ type: 'assistant_text', ref: 'store-front/main', text: 'push the fix next' });
		store.dispatch({
			type: 'ask_opened',
			ask: {
				id: 'ui-dock',
				ref: 'store-front/main',
				at: 3,
				kind: 'permission',
				toolName: 'Bash',
				summary: 'run git push',
				input: { command: 'git push' },
				suggestions: [],
			},
		});
		const dock = page.locator('.vo-bar > section[aria-label="permission"]');
		await dock.waitFor({ timeout: 5000 });
		const stream = page.locator('.stream');
		expect(await stream.getByText('push the fix next').isVisible()).toBe(true);
		const [streamBox, dockBox] = [await stream.boundingBox(), await dock.boundingBox()];
		expect(dockBox?.y ?? 0).toBeGreaterThanOrEqual(
			(streamBox?.y ?? 0) + (streamBox?.height ?? 0) - 1,
		);
		expect(await page.locator('.vs-state').count()).toBe(0);

		await dock.getByRole('button', { name: 'Allow', exact: true }).click();
		await waitUntil(() => store.state.asks.every((ask) => ask.id !== 'ui-dock'));
		await context.close();
	}, 20_000);

	it("a question docks below the stream, right above the voice bar's mic row; its X declines it", async () => {
		const { context, page } = await signIn();
		await page.setViewportSize({ width: 1440, height: 900 });
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		store.dispatch({
			type: 'ask_opened',
			ask: {
				id: 'ui-decline',
				ref: 'store-front/main',
				at: 4,
				kind: 'question',
				input: {},
				questions: [
					{
						question: 'Keep the old checkout flow behind a flag?',
						multiSelect: false,
						options: [{ label: 'Yes, behind a flag' }, { label: 'No, replace it' }],
					},
				],
			},
		});
		const card = page.locator('section[aria-label="question"]');
		await card.waitFor({ timeout: 5000 });

		// Measured once the sheet has risen into place.
		await page.evaluate(() =>
			Promise.all(document.getAnimations().map((animation) => animation.finished)),
		);
		const layout = await page.evaluate(() => {
			const dock = document.querySelector('section[aria-label="question"]') as HTMLElement;
			const bar = document.querySelector('.vo-bar') as HTMLElement;
			const stream = document.querySelector('.vo-stream') as HTMLElement;
			const below = dock.nextElementSibling as HTMLElement;

			return {
				isFirstInBar: bar.firstElementChild === dock,
				belowStream: dock.getBoundingClientRect().top >= stream.getBoundingClientRect().bottom - 1,
				// A raised sheet: a small gap, then what comes next in the bar.
				gapToNext: Math.round(
					below.getBoundingClientRect().top - dock.getBoundingClientRect().bottom,
				),
				barBottom: Math.round(bar.getBoundingClientRect().bottom),
				pageScrolls: document.scrollingElement
					? document.scrollingElement.scrollHeight > window.innerHeight
					: false,
			};
		});
		expect(layout).toEqual({
			isFirstInBar: true,
			belowStream: true,
			gapToNext: 2,
			barBottom: 900,
			pageScrolls: false,
		});

		await page.getByRole('button', { name: 'Decline the question' }).click();
		await waitUntil(() => listSentActions('decline_question').length > 0);
		expect(listSentActions('decline_question').at(-1)).toEqual({
			type: 'decline_question',
			askId: 'ui-decline',
		});
		await card.waitFor({ state: 'detached', timeout: 5000 });
		expect(store.state.asks.some((ask) => ask.id === 'ui-decline')).toBe(false);
		await context.close();
	}, 20_000);

	it("the workstream's sidebar at 1440×900 → beside the whole session column, its divider down to the bottom of the history", async () => {
		const { context, page } = await signIn();
		await page.setViewportSize({ width: 1440, height: 900 });
		await ensureIdle('store-front/main');
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		await page.locator('.ws-side').waitFor({ timeout: 5000 });

		const layout = await page.evaluate(() => {
			const aside = document.querySelector('.ws-side') as HTMLElement;
			const column = document.querySelector('.ws-col') as HTMLElement;
			const stream = document.querySelector('.vo-stream') as HTMLElement;
			const style = getComputedStyle(aside);

			return {
				asideTop: Math.round(aside.getBoundingClientRect().top),
				columnTop: Math.round(column.getBoundingClientRect().top),
				asideBottom: Math.round(aside.getBoundingClientRect().bottom),
				streamBottom: Math.round(stream.getBoundingClientRect().bottom),
				border: `${style.borderLeftWidth} ${style.borderLeftStyle}`,
			};
		});

		expect(layout.asideTop).toBe(layout.columnTop);
		expect(layout.asideBottom).toBe(layout.streamBottom);
		expect(layout.border).toBe('1px solid');
		await context.close();
	}, 20_000);

	const listSentActions = (type: Action['type']) =>
		received.flatMap((entry) =>
			entry.message.type === 'action' && entry.message.action.type === type
				? [entry.message.action]
				: [],
		);

	it('sessions asking sessions: a card on the asker with the live step and View steps, a side-panel row on the asked; work it would need ends the card, never an Allow', async () => {
		const { context, page } = await signIn();
		const ASKER = 'store-front/main';
		const ASKED = 'checkout-api/main';

		store.dispatch({ type: 'session_started', ref: ASKED });
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: ASKER } });
		store.dispatch({
			type: 'session_ask_requested',
			ref: ASKER,
			id: 'ui-peer-1',
			kind: 'ask',
			session: ASKED,
			text: 'Does /orders work on staging?',
			files: [],
		});
		store.dispatch({
			type: 'session_fork_item',
			ref: ASKED,
			id: 'ui-peer-1',
			item: { kind: 'tool', name: 'Grep', summary: 'search for /orders' },
		});

		const card = page.locator('.stream .pc[data-request="ask"]').last();

		await card.getByText('search for /orders').waitFor({ timeout: 5000 });
		expect(await card.locator('.pc-pill').textContent()).toBe('Waiting');

		// View steps opens the copy's steps, live, from the asking side.
		await card.getByRole('button', { name: 'View steps' }).click();
		const steps = page.getByRole('dialog', { name: 'steps of a copy answering another session' });

		await steps.getByText('search for /orders').waitFor({ timeout: 5000 });
		await page.keyboard.press('Escape');
		await steps.waitFor({ state: 'detached' });

		store.dispatch({
			type: 'session_fork_settled',
			ref: ASKED,
			id: 'ui-peer-1',
			status: 'needs_work',
			answer: 'run the staging check for /orders',
			files: [],
			read: [],
		});
		await card.getByText('No answer').waitFor({ timeout: 5000 });
		expect(await page.locator('section[aria-label="request from another session"]').count()).toBe(
			0,
		);

		// The asked session: no card in its conversation, a row in its side panel that opens the steps.
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: ASKED } });
		const row = page.locator(
			'section[aria-label="asked by other sessions"] [data-request="ui-peer-1"]',
		);

		await row.waitFor({ timeout: 5000 });
		expect(await page.locator('.stream .pc[data-request="ask"]').count()).toBe(0);
		await row.click();
		await steps.getByText('search for /orders').waitFor({ timeout: 5000 });
		await page.keyboard.press('Escape');
		await context.close();
	}, 20_000);

	it('a secret → the lock dock, Allow, then Copied with its file', async () => {
		const { context, page } = await signIn();
		const ASKER = 'store-front/main';
		const ASKED = 'checkout-api/main';

		await ensureIdle(ASKED);

		// A history long enough to scroll: a card in a crowded grid must keep its height.
		for (let index = 0; index < 60; index++) {
			store.dispatch({ type: 'assistant_text', ref: ASKER, text: `earlier line ${index}` });
		}

		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: ASKER } });

		store.dispatch({
			type: 'session_ask_requested',
			ref: ASKER,
			id: 'ui-secret-1',
			kind: 'secret',
			session: ASKED,
			text: 'STRIPE_KEY',
			files: [],
		});

		const dock = page.locator('section[aria-label="request from another session"]');

		await dock.getByText('wants a copy of').waitFor({ timeout: 5000 });
		expect(await dock.textContent()).toContain('Neither session sees the value.');
		await dock.getByRole('button', { name: /Allow/ }).click();
		await waitUntil(
			() =>
				store.state.sessions[ASKER]?.stream.some(
					(item) =>
						item.kind === 'session_ask' &&
						item.requestId === 'ui-secret-1' &&
						item.status === 'asking',
				) ?? false,
		);
		store.dispatch({
			type: 'secret_transferred',
			ref: ASKED,
			id: 'ui-secret-1',
			path: '/s/ui/STRIPE_KEY.env',
		});

		const secret = page.locator('.stream .pc[data-request="secret"]').last();

		await secret.getByText('Copied').waitFor({ timeout: 5000 });
		expect(await secret.textContent()).toContain('/s/ui/STRIPE_KEY.env');
		// No card collapses to nothing, however long the history around it.
		expect(
			await page
				.locator('.stream .pc')
				.evaluateAll((cards) => cards.every((card) => card.getBoundingClientRect().height > 0)),
		).toBe(true);

		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: ASKED } });
		await page
			.locator('section[aria-label="asked by other sessions"] [data-request="ui-secret-1"]')
			.getByText('copied')
			.waitFor({ timeout: 5000 });
		// Both took a message: their turns end so the tests after find them idle, and the asker's last
		// words no longer name the asked session (other screens' Elsewhere rows show them).
		store.dispatch({ type: 'turn_ended', ref: ASKED, costUsd: 0, text: 'Done.' });
		store.dispatch({ type: 'turn_ended', ref: ASKER, costUsd: 0, text: 'Done.' });
		store.dispatch({ type: 'send', ref: ASKER, text: 'carry on' });
		store.dispatch({ type: 'turn_ended', ref: ASKER, costUsd: 0, text: 'Done.' });
		await context.close();
	}, 20_000);

	it('a narrow window (390, loaded wide): an asking card with a wide answer, and the asked side panel, never scroll the page sideways', async () => {
		const ASKER = 'store-front/main';
		const ASKED = 'checkout-api/main';
		// Loaded wide, then narrowed: the desktop arrangement at 390. A page that opens that narrow is
		// a phone, and gets the phone's own layout (the phone block).
		const context = await browser.newContext({ permissions: ['microphone'], hasTouch: true });
		const page = await context.newPage();
		watchErrors(page);
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: ASKER } });
		store.dispatch({
			type: 'session_ask_requested',
			ref: ASKER,
			id: 'ui-phone-1',
			kind: 'ask',
			session: ASKED,
			text: 'Which config files set the retry limit for the order totals endpoint in production?',
			files: [],
		});
		store.dispatch({
			type: 'session_fork_settled',
			ref: ASKED,
			id: 'ui-phone-1',
			status: 'answered',
			answer: `Here:\n\n\`\`\`\n${'config/production/order-totals/retry-limits.yaml '.repeat(4)}\n\`\`\``,
			files: [],
			read: ['config/production/order-totals/retry-limits.yaml'],
		});

		try {
			await page.goto(`http://localhost:${gateway.port}/login?token=${TOKEN}`);
			await page.goto(`http://localhost:${gateway.port}/voice`);
			await page.setViewportSize({ width: 390, height: 844 });
			await page
				.locator('.stream .pc[data-request="ask"]')
				.last()
				.getByText('View steps')
				.waitFor({ timeout: 5000 });
			expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);

			// The steps window fits the phone too.
			await page.locator('.stream .pc[data-request="ask"]').last().getByText('View steps').click();
			await page
				.getByRole('dialog', { name: 'steps of a copy answering another session' })
				.waitFor({ timeout: 5000 });
			expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
			await page.keyboard.press('Escape');

			store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: ASKED } });
			await page
				.locator('section[aria-label="asked by other sessions"]')
				.waitFor({ timeout: 5000 });
			expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
		} finally {
			await context.close();
		}
	}, 20_000);

	it('a long plan → its text scrolls, Approve stays on screen', async () => {
		const { context, page } = await signIn();
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		store.dispatch({
			type: 'ask_opened',
			ask: {
				id: 'ui-plan-long',
				ref: 'store-front/main',
				at: 1,
				kind: 'plan',
				input: {},
				plan: Array.from({ length: 80 }, (_, index) => `${index + 1}. Step ${index + 1}.`).join(
					'\n',
				),
			},
		});
		const dock = page.locator('section[aria-label="plan"]');
		const plan = dock.locator('.sh-plan');
		await plan.waitFor({ timeout: 5000 });
		const viewport = page.viewportSize();

		const isApproveInView = async () => {
			const approve = await dock
				.getByRole('button', { name: 'Approve', exact: true })
				.boundingBox();

			return approve && viewport ? approve.y + approve.height <= viewport.height : false;
		};

		expect(await plan.evaluate((node) => node.scrollHeight > node.clientHeight)).toBe(true);
		expect(await isApproveInView()).toBe(true);
		expect(await dock.evaluate((node) => node.scrollHeight <= node.clientHeight + 1)).toBe(true);

		// Read it all: as tall as the sheet allows, still its own scroller, Approve still in view.
		const collapsed = (await plan.boundingBox())?.height ?? 0;
		await dock.getByRole('button', { name: 'Read it all' }).click();
		await dock.getByRole('button', { name: 'Show less' }).waitFor({ timeout: 5000 });
		expect((await plan.boundingBox())?.height ?? 0).toBeGreaterThan(collapsed);
		expect(await plan.evaluate((node) => node.scrollHeight > node.clientHeight)).toBe(true);
		expect(await isApproveInView()).toBe(true);
		await dock.getByRole('button', { name: 'Show less' }).click();
		await dock.getByRole('button', { name: 'Read it all' }).waitFor({ timeout: 5000 });
		expect(Math.round((await plan.boundingBox())?.height ?? 0)).toBe(Math.round(collapsed));
		store.dispatch({ type: 'ask_closed', askId: 'ui-plan-long' });
		await context.close();
	}, 20_000);

	it('plan dock → Approve approves; "Change the plan…" rejects it with the reason', async () => {
		const { context, page } = await signIn();
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		store.dispatch({
			type: 'ask_opened',
			ask: {
				id: 'ui-plan1',
				ref: 'store-front/main',
				at: 1,
				kind: 'plan',
				input: {},
				plan: 'Add an events table.',
			},
		});
		const dock = page.locator('section[aria-label="plan"]');
		await dock.getByRole('button', { name: 'Approve', exact: true }).click();
		await waitUntil(() => listSentActions('answer_plan').length > 0);
		expect(listSentActions('answer_plan').at(-1)).toEqual({
			type: 'answer_plan',
			askId: 'ui-plan1',
			isApproved: true,
		});

		store.dispatch({
			type: 'ask_opened',
			ask: {
				id: 'ui-plan2',
				ref: 'store-front/main',
				at: 2,
				kind: 'plan',
				input: {},
				plan: 'Drop the orders table.',
			},
		});
		await dock.getByText('Drop the orders table.').waitFor({ timeout: 5000 });
		await dock.getByRole('button', { name: 'Change the plan…' }).click();
		const field = dock.getByLabel('What should change? It plans again with your words');
		// Opened, the field has the keyboard, and Send waits for words.
		expect(await field.evaluate((node) => node === document.activeElement)).toBe(true);
		expect(await dock.getByRole('button', { name: 'Send' }).isDisabled()).toBe(true);
		await field.fill('keep the orders table');
		await dock.getByRole('button', { name: 'Send' }).click();
		await waitUntil(() =>
			listSentActions('answer_plan').some(
				(action) => action.type === 'answer_plan' && action.askId === 'ui-plan2',
			),
		);
		expect(listSentActions('answer_plan').at(-1)).toEqual({
			type: 'answer_plan',
			askId: 'ui-plan2',
			isApproved: false,
			message: 'keep the orders table',
		});
		await context.close();
	}, 20_000);

	it('plan dock → the plan renders as Markdown, not as raw text', async () => {
		const { context, page } = await signIn();
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		store.dispatch({
			type: 'ask_opened',
			ask: {
				id: 'ui-plan3',
				ref: 'store-front/main',
				at: 3,
				kind: 'plan',
				input: {},
				plan: '## Steps\n\n1. **Add** an events table\n2. Backfill it',
			},
		});
		const quote = page.locator('section[aria-label="plan"] .sh-plan');
		await quote.locator('ol li strong', { hasText: 'Add' }).waitFor({ timeout: 5000 });
		expect(await quote.locator('h2', { hasText: 'Steps' }).isVisible()).toBe(true);
		expect(await quote.getByText('## Steps').count()).toBe(0);
		expect(await quote.evaluate((element) => getComputedStyle(element).whiteSpace)).not.toBe(
			'pre-wrap',
		);
		store.dispatch({ type: 'ask_closed', askId: 'ui-plan3' });
		await context.close();
	}, 20_000);

	it('a blocked call, docked above the text box → "Allow once" lets it through; "Leave it blocked" dismisses it', async () => {
		const { context, page } = await signIn();
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		store.dispatch({
			type: 'denied',
			ref: 'store-front/main',
			toolName: 'Bash',
			summary: 'rm -rf dist',
		});
		// Docked above the text box with the other things a session waits on, not under its header.
		const dock = page.locator('.vo-bar section[aria-label="denied"]');
		await dock.getByRole('button', { name: 'Allow once' }).click();
		await waitUntil(() => listSentActions('allow_denied').length > 0);

		store.dispatch({
			type: 'denied',
			ref: 'store-front/main',
			toolName: 'Bash',
			summary: 'rm -rf build',
		});
		await dock.getByText(/rm -rf build/).waitFor({ timeout: 5000 });
		await dock.getByRole('button', { name: 'Leave it blocked' }).click();
		await waitUntil(() => listSentActions('dismiss_denial').length > 0);
		expect(store.state.denials).toEqual([]);
		await context.close();
	}, 20_000);

	it('"Allow once" on an idle session → the stream shows "Allowed once" in its own style, not as your words', async () => {
		const { context, page } = await signIn();
		await ensureIdle('checkout-api/main');
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'checkout-api/main' } });
		store.dispatch({
			type: 'denied',
			ref: 'checkout-api/main',
			toolName: 'Bash',
			summary: 'run git push',
		});
		await page
			.locator('section[aria-label="denied"]')
			.getByRole('button', { name: 'Allow once' })
			.click();
		const stream = page.locator('.stream');
		const approval = stream.locator('.line.approval');
		await approval.waitFor({ timeout: 5000 });

		expect(await approval.textContent()).toBe('✓ Allowed once: run git push');
		expect(await stream.getByText(/The user allows this once/).count()).toBe(0);
		store.dispatch({ type: 'turn_ended', ref: 'checkout-api/main', costUsd: 0, text: '' });
		await context.close();
	}, 20_000);

	const openPermission = (
		id: string,
		patch: Partial<Extract<PendingAsk, { kind: 'permission' }>> = {},
	) =>
		store.dispatch({
			type: 'ask_opened',
			ask: {
				id,
				ref: 'store-front/main',
				at: 1,
				kind: 'permission',
				toolName: 'Bash',
				summary: 'run bun test && git push',
				input: { command: 'bun test && git push', description: 'Run the tests, then push' },
				suggestions: [
					{
						type: 'addRules',
						behavior: 'allow',
						destination: 'localSettings',
						rules: [{ toolName: 'Bash', ruleContent: 'bun test:*' }],
					},
				],
				...patch,
			},
		});

	it('permission sheet → Always remembers; Deny denies; "Deny and say why…" sends the reason, Esc backs out', async () => {
		const { context, page } = await signIn();
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		const sheet = page.locator('section[aria-label="permission"]');
		const lastAnswer = () =>
			listSentActions('answer_permission').at(-1) as
				| Extract<Action, { type: 'answer_permission' }>
				| undefined;

		openPermission('ui-perm-always');
		await sheet.getByRole('button', { name: 'Always allow bun test' }).click();
		await waitUntil(() => lastAnswer()?.askId === 'ui-perm-always');
		expect(lastAnswer()).toEqual({
			type: 'answer_permission',
			askId: 'ui-perm-always',
			decision: 'always',
		});

		openPermission('ui-perm-deny');
		await sheet.getByRole('button', { name: 'Deny', exact: true }).click();
		await waitUntil(() => lastAnswer()?.askId === 'ui-perm-deny');
		expect(lastAnswer()).toEqual({
			type: 'answer_permission',
			askId: 'ui-perm-deny',
			decision: 'deny',
		});

		openPermission('ui-perm-why');
		const why = sheet.getByRole('button', { name: 'Deny and say why…' });
		await why.click();
		const field = sheet.getByLabel('What should it do instead?');
		expect(await field.evaluate((node) => node === document.activeElement)).toBe(true);
		expect(await sheet.getByRole('button', { name: 'Deny and send' }).isDisabled()).toBe(true);
		// Enter on an empty field sends nothing.
		await field.press('Enter');
		// Esc backs out of the field only: the session stays on screen, focus back where it was.
		await field.press('Escape');
		await why.waitFor({ timeout: 5000 });
		expect(await why.evaluate((node) => node === document.activeElement)).toBe(true);
		// A page Esc that leaked would have sent its switch_view by now.
		await Bun.sleep(300);
		expect(store.state.view).toMatchObject({ kind: 'session', ref: 'store-front/main' });
		expect(lastAnswer()?.askId).toBe('ui-perm-deny');

		await why.click();
		await field.fill('use the staging remote');
		await field.press('Enter');
		await waitUntil(() => lastAnswer()?.askId === 'ui-perm-why');
		expect(lastAnswer()).toEqual({
			type: 'answer_permission',
			askId: 'ui-perm-why',
			decision: 'deny',
			message: 'use the staging remote',
		});
		await context.close();
	}, 20_000);

	it('a field left open on one ask → closed on the next: its answers are back', async () => {
		const { context, page } = await signIn();
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		const sheet = page.locator('section[aria-label="permission"]');

		// Both wait at once: closing the first puts the second on screen in the same render, so only
		// the sheet's key can take the open field away.
		openPermission('ui-perm-a');
		openPermission('ui-perm-b', { input: { command: 'git status' } });
		await sheet.getByRole('button', { name: 'Deny and say why…' }).click();
		await sheet.getByLabel('What should it do instead?').fill('half a thought');
		store.dispatch({ type: 'ask_closed', askId: 'ui-perm-a' });
		await sheet.locator('.sh-cmd', { hasText: 'git status' }).waitFor({ timeout: 5000 });

		expect(await sheet.getByLabel('What should it do instead?').count()).toBe(0);
		expect(await sheet.getByRole('button', { name: 'Allow', exact: true }).isVisible()).toBe(true);
		store.dispatch({ type: 'ask_closed', askId: 'ui-perm-b' });
		await context.close();
	}, 20_000);

	it('question sheet → "Something else…" answers in your words; a multi-select sends every pick; the next question starts closed', async () => {
		const { context, page } = await signIn();
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		const sheet = page.locator('section[aria-label="question"]');
		const lastAnswer = () =>
			listSentActions('answer_question').at(-1) as
				| Extract<Action, { type: 'answer_question' }>
				| undefined;
		store.dispatch({
			type: 'ask_opened',
			ask: {
				id: 'ui-q-own',
				ref: 'store-front/main',
				at: 1,
				kind: 'question',
				input: {},
				questions: [
					{
						question: 'Where should the retry happen?',
						multiSelect: false,
						options: [{ label: 'In the test' }, { label: 'In the client' }],
					},
					{
						question: 'Which suites?',
						multiSelect: true,
						options: [{ label: 'unit' }, { label: 'e2e' }, { label: 'lint' }],
					},
				],
			},
		});

		await sheet.getByRole('button', { name: 'Something else…' }).click();
		await sheet.getByLabel('Your own answer').fill('only on 502s');
		await sheet.getByRole('button', { name: 'Answer', exact: true }).click();
		await waitUntil(() => lastAnswer()?.askId === 'ui-q-own');
		expect(lastAnswer()).toEqual({
			type: 'answer_question',
			askId: 'ui-q-own',
			answers: { 'Where should the retry happen?': 'only on 502s' },
		});

		// Recorded, the sheet moves on to the second question, its field closed.
		await sheet.getByText('Which suites?').waitFor({ timeout: 5000 });
		expect(await sheet.getByLabel('Your own answer').count()).toBe(0);
		expect(await sheet.locator('.sh-steps').innerText()).toContain('2 of 2');

		const send = sheet.getByRole('button', { name: 'Send', exact: true });
		expect(await send.isDisabled()).toBe(true);
		// Picked, then unpicked: Send waits again.
		await sheet.getByRole('button', { name: /e2e/ }).click();
		expect(await send.isDisabled()).toBe(false);
		await sheet.getByRole('button', { name: /e2e/ }).click();
		expect(await send.isDisabled()).toBe(true);
		await sheet.getByRole('button', { name: /lint/ }).click();
		await sheet.getByRole('button', { name: /unit/ }).click();
		expect(await sheet.getByRole('button', { name: /unit/ }).getAttribute('aria-pressed')).toBe(
			'true',
		);
		await send.click();
		await waitUntil(() => listSentActions('answer_question').length >= 2);
		// In the order listed, whatever order they were picked in.
		expect(lastAnswer()).toEqual({
			type: 'answer_question',
			askId: 'ui-q-own',
			answers: { 'Which suites?': 'unit, lint' },
		});
		store.dispatch({ type: 'ask_closed', askId: 'ui-q-own' });
		await context.close();
	}, 20_000);

	it('switch sheet → After this keeps your words for later; Switch now stops the work for them', async () => {
		const { context, page } = await signIn();
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		const sheet = page.locator('section[aria-label="switch"]');
		const openRedirect = (id: string) =>
			store.dispatch({
				type: 'ask_opened',
				ask: {
					id,
					ref: 'store-front/main',
					at: 1,
					kind: 'redirect',
					text: 'check the totals on mobile',
					target: null,
				},
			});

		openRedirect('ui-switch-after');
		await sheet.getByText('check the totals on mobile').waitFor({ timeout: 5000 });
		await sheet.getByRole('button', { name: 'After this', exact: true }).click();
		await waitUntil(() => listSentActions('answer_redirect').length > 0);
		expect(listSentActions('answer_redirect').at(-1)).toEqual({
			type: 'answer_redirect',
			askId: 'ui-switch-after',
			isApproved: false,
		});
		await sheet.waitFor({ state: 'detached', timeout: 5000 });

		openRedirect('ui-switch-now');
		await sheet.getByRole('button', { name: 'Switch now', exact: true }).click();
		await waitUntil(() => listSentActions('answer_redirect').length > 1);
		expect(listSentActions('answer_redirect').at(-1)).toEqual({
			type: 'answer_redirect',
			askId: 'ui-switch-now',
			isApproved: true,
		});
		await sheet.waitFor({ state: 'detached', timeout: 5000 });
		await ensureIdle('store-front/main');
		await context.close();
	}, 20_000);

	it("Space on a sheet's own button → clicks it, never starts the mic", async () => {
		const { context, page, client } = await openMicTab();
		// The mic tab's own Esc leaves whatever screen it opened on: the session comes after.
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		openPermission('ui-perm-space');
		const allow = page
			.locator('section[aria-label="permission"]')
			.getByRole('button', { name: 'Allow', exact: true });
		await allow.waitFor({ timeout: 5000 });
		const starts = listFromClient(client, 'ptt_start').length;

		await allow.focus();
		await page.keyboard.press('Space');
		await waitUntil(() =>
			listSentActions('answer_permission').some(
				(action) => 'askId' in action && action.askId === 'ui-perm-space',
			),
		);
		expect(listSentActions('answer_permission').at(-1)).toEqual({
			type: 'answer_permission',
			askId: 'ui-perm-space',
			decision: 'allow',
		});
		await Bun.sleep(300);
		expect(listFromClient(client, 'ptt_start')).toHaveLength(starts);
		await context.close();
	}, 20_000);

	it('the mode menu → Esc closes it and stays on the session', async () => {
		const { context, page } = await signIn();
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		await page.locator('.perm-chip').click();
		const menu = page.locator('.perm-menu');
		await menu.waitFor({ timeout: 5000 });
		await page.keyboard.press('Escape');
		await menu.waitFor({ state: 'detached', timeout: 5000 });
		await Bun.sleep(300);
		expect(store.state.view).toMatchObject({ kind: 'session', ref: 'store-front/main' });
		await context.close();
	}, 20_000);

	it('a narrow window (390, loaded wide): a long command, its open field, a long question and a whole plan → nothing scrolls sideways, the answers stay on screen', async () => {
		// Loaded wide, then narrowed: the desktop arrangement at 390. A page that opens that narrow is
		// a phone, and gets the phone's own layout (the phone block).
		const context = await browser.newContext({ permissions: ['microphone'], hasTouch: true });
		const page = await context.newPage();
		watchErrors(page);
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		// The page never scrolls sideways, and no sheet is cut off at the screen's edge either.
		const isSheetInside = () =>
			page.evaluate(() =>
				[...document.querySelectorAll('.vo-bar > *')].every(
					(node) => node.getBoundingClientRect().right <= window.innerWidth,
				),
			);

		const isInView = async (name: string) => {
			const box = await page.getByRole('button', { name, exact: true }).boundingBox();

			return box ? box.y + box.height <= 844 && box.x + box.width <= 390 : false;
		};

		try {
			await page.goto(`http://localhost:${gateway.port}/login?token=${TOKEN}`);
			await page.goto(`http://localhost:${gateway.port}/voice`);
			await page.setViewportSize({ width: 390, height: 844 });
			openPermission('ui-phone-perm', {
				input: {
					command: `pnpm --filter @store/checkout-web exec playwright test ${'e2e/checkout/totals-retry.spec.ts '.repeat(6)}&& git push origin crew/store-front/main`,
				},
			});
			const sheet = page.locator('section[aria-label="permission"]');
			await sheet.waitFor({ timeout: 5000 });
			expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
			expect(await isInView('Allow')).toBe(true);
			await sheet.getByRole('button', { name: 'Deny and say why…' }).click();
			await sheet.getByLabel('What should it do instead?').waitFor({ timeout: 5000 });
			expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
			expect(await isInView('Deny and send')).toBe(true);
			expect(await isSheetInside()).toBe(true);
			store.dispatch({ type: 'ask_closed', askId: 'ui-phone-perm' });

			store.dispatch({
				type: 'ask_opened',
				ask: {
					id: 'ui-phone-q',
					ref: 'store-front/main',
					at: 1,
					kind: 'question',
					input: {},
					questions: [
						{
							question:
								'Which of these should the retry wrap, given the totals request can time out?',
							multiSelect: true,
							options: Array.from({ length: 10 }, (_, index) => ({
								label: `Option ${index + 1} with a fairly long name`,
								description: 'retry-limits.yaml in config/production/order-totals/ '.repeat(2),
							})),
						},
					],
				},
			});
			const question = page.locator('section[aria-label="question"]');
			await question.waitFor({ timeout: 5000 });
			expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
			// Ten long options: the sheet keeps to its share of the screen, its options scroll, Send stays.
			expect((await question.boundingBox())?.height ?? 900).toBeLessThanOrEqual(844 * 0.6 + 1);
			expect(
				await question
					.locator('.sh-options')
					.evaluate((node) => node.scrollHeight > node.clientHeight),
			).toBe(true);
			expect(await isInView('Send')).toBe(true);
			expect(await isSheetInside()).toBe(true);
			store.dispatch({ type: 'ask_closed', askId: 'ui-phone-q' });

			store.dispatch({
				type: 'ask_opened',
				ask: {
					id: 'ui-phone-plan',
					ref: 'store-front/main',
					at: 1,
					kind: 'plan',
					input: {},
					plan: Array.from({ length: 40 }, (_, index) => `${index + 1}. Step ${index + 1}.`).join(
						'\n',
					),
				},
			});
			const plan = page.locator('section[aria-label="plan"]');
			await plan.getByRole('button', { name: 'Read it all' }).click();
			await plan.getByRole('button', { name: 'Show less' }).waitFor({ timeout: 5000 });
			expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
			expect(await isInView('Approve')).toBe(true);
			expect(await isSheetInside()).toBe(true);
			store.dispatch({ type: 'ask_closed', askId: 'ui-phone-plan' });
		} finally {
			await context.close();
		}
	}, 20_000);

	it('queued messages → "2 queued" in the box; its list cancels exactly that one; the spoken line shows what Voice OS last said', async () => {
		const { context, page } = await signIn();
		// Whatever state earlier tests left checkout in, a message sent behind a turn waits in its queue.
		store.dispatch({ type: 'activate', ref: 'checkout-api/main' });
		await waitUntil(
			() =>
				!['stopped', 'starting'].includes(
					store.state.sessions['checkout-api/main']?.status ?? 'stopped',
				),
		);
		store.dispatch({ type: 'send', ref: 'checkout-api/main', text: 'run the tests' });
		store.dispatch({ type: 'send', ref: 'checkout-api/main', text: 'then deploy to staging' });
		store.dispatch({ type: 'send', ref: 'checkout-api/main', text: 'and post the link' });
		store.dispatch({ type: 'send', ref: 'checkout-api/main', text: 'then close the issue' });
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'checkout-api/main' } });
		// The first may have started a turn of its own: the rest wait.
		const queuedCount = () => store.state.sessions['checkout-api/main']?.queue.length ?? 0;
		const before = queuedCount();
		const queued = store.state.sessions['checkout-api/main']?.queue.find(
			(queuedMessage) => queuedMessage.text === 'then deploy to staging',
		);
		const chip = page.locator('.vo-composer .qchip');
		await chip.getByText('queued').waitFor({ timeout: 5000 });
		expect(before).toBeGreaterThanOrEqual(3);
		expect(await chip.getAttribute('aria-label')).toBe(`${before} queued`);
		await chip.click();
		const item = page.locator('.qchip-pop .qitem', { hasText: 'then deploy to staging' });
		await item.getByRole('button', { name: /cancel/ }).click();
		await waitUntil(() => listSentActions('cancel_queued').length > 0);
		expect(listSentActions('cancel_queued').at(-1)).toEqual({
			type: 'cancel_queued',
			ref: 'checkout-api/main',
			queuedId: queued?.id ?? '',
		});
		await waitUntil(() => queuedCount() === before - 1);
		await page.locator(`.qchip[aria-label="${before - 1} queued"]`).waitFor({ timeout: 5000 });

		// ▲ now on a row → that message, by its id.
		const list = page.locator('.qchip-pop');
		const second = store.state.sessions['checkout-api/main']?.queue[1];
		await list.locator('.qitem').nth(1).getByRole('button', { name: /now/ }).click();
		await waitUntil(() => listSentActions('promote_queued').length > 0);
		expect(listSentActions('promote_queued').at(-1)).toEqual({
			type: 'promote_queued',
			ref: 'checkout-api/main',
			queuedId: second?.id ?? '',
		});

		// Esc closes the list only: the session stays on screen, the keyboard back on the chip.
		await list.waitFor({ timeout: 5000 });
		await list.getByRole('button', { name: /now/ }).first().focus();
		await page.keyboard.press('Escape');
		await list.waitFor({ state: 'detached', timeout: 5000 });
		expect(await chip.evaluate((node) => node === document.activeElement)).toBe(true);
		await Bun.sleep(300);
		expect(store.state.view).toMatchObject({ kind: 'session', ref: 'checkout-api/main' });

		// A press elsewhere closes it too.
		await chip.click();
		await list.waitFor({ timeout: 5000 });
		await page.locator('.stream').click({ position: { x: 5, y: 5 } });
		await list.waitFor({ state: 'detached', timeout: 5000 });

		// The last one cancelled: no chip, no list.
		await chip.click();

		while (queuedCount() > 0) {
			const left = queuedCount();
			await list
				.locator('.qitem')
				.first()
				.getByRole('button', { name: /cancel/ })
				.click();
			await waitUntil(() => queuedCount() < left);
		}

		await chip.waitFor({ state: 'detached', timeout: 5000 });
		expect(await page.locator('.qchip-pop').count()).toBe(0);

		store.dispatch({
			type: 'spoken',
			text: 'checkout api main is running the tests.',
			source: 'narrator',
		});
		await page
			.locator('.speech .said', { hasText: 'checkout api main is running the tests.' })
			.waitFor({ timeout: 5000 });
		store.dispatch({ type: 'turn_ended', ref: 'checkout-api/main', costUsd: 0, text: 'Done.' });
		await context.close();
	}, 20_000);

	it("the spoken line on a session's screen → another session's narration hidden; Voice OS and alerts shown; Active shows all", async () => {
		const { context, page } = await signIn();
		const said = page.locator('.speech .said');
		const speak = (text: string, source: 'narrator' | 'kernel' | 'alert', ref?: string) =>
			store.dispatch({ type: 'spoken', text, source, ...(ref ? { ref } : {}) });
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });

		speak('Store front: the tests pass.', 'narrator', 'store-front/main');
		speak('Checkout: the migration is written.', 'narrator', 'checkout-api/main');
		await said.getByText('Store front: the tests pass.').waitFor({ timeout: 5000 });

		speak('Nothing else is waiting.', 'kernel');
		await said.getByText('Nothing else is waiting.').waitFor({ timeout: 5000 });

		speak('Checkout wants to push. Allow?', 'alert', 'checkout-api/main');
		await said.getByText('Checkout wants to push. Allow?').waitFor({ timeout: 5000 });

		speak('Checkout: pushed.', 'narrator', 'checkout-api/main');
		await Bun.sleep(200);
		expect(await said.innerText()).toBe('Checkout wants to push. Allow?');

		store.dispatch({ type: 'switch_view', view: { kind: 'active' } });
		await said.getByText('Checkout: pushed.').waitFor({ timeout: 5000 });
		await context.close();
	}, 20_000);

	it('a turn that needs you → no strip of its own: the question is in the stream, its Home row says so', async () => {
		const { context, page } = await signIn();
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		store.dispatch({ type: 'assistant_text', ref: 'store-front/main', text: 'Ready: push it?' });
		store.dispatch({
			type: 'narration',
			ref: 'store-front/main',
			needsUser: true,
			text: 'store front asks: push it?',
		});
		await page.locator('.stream', { hasText: 'push it?' }).waitFor({ timeout: 5000 });
		store.dispatch({ type: 'narration', ref: 'store-front/main', needsUser: false, text: '' });

		// One session waiting on you and another's plain update: each counted once, the waiting one not
		// also as an update.
		store.dispatch({ type: 'switch_view', view: { kind: 'active' } });
		store.dispatch({
			type: 'narration',
			ref: 'checkout-api/main',
			needsUser: true,
			text: 'checkout api asks: merge it?',
		});
		store.dispatch({
			type: 'meanwhile_added',
			ref: 'checkout-api/main',
			kind: 'needs',
			about: 'merge it?',
		});
		store.dispatch({
			type: 'meanwhile_added',
			ref: 'store-front/main',
			kind: 'done',
			about: 'the tests pass',
		});
		// The waiting one says so in its own row and leads Waiting on you; the updates wait for the
		// quiet, in the moments row.
		await page
			.locator('.ws-home-row.waiting[data-ref="checkout-api/main"]', { hasText: 'merge it?' })
			.waitFor({ timeout: 5000 });
		await page
			.locator('section[aria-label="Waiting on you"]', { hasText: 'checkout-api/main' })
			.waitFor({ timeout: 5000 });
		await page.getByText('2 updates from other sessions').waitFor({ timeout: 5000 });

		store.dispatch({ type: 'narration', ref: 'checkout-api/main', needsUser: false, text: '' });
		store.dispatch({ type: 'play_meanwhile' });
		await context.close();
	}, 20_000);

	const openSpeakerTab = async (): Promise<SpeakerTab> => {
		const { page } = await signIn();
		const before = received.length;
		await page.locator('body').click();
		await page.keyboard.press('Escape');
		await waitUntil(() => received.length > before);
		const client = received.at(-1)?.client ?? '';
		// Done only once the audio has actually played out.
		const done = () =>
			received
				.filter((entry) => entry.client === client && entry.message.type === 'audio_done')
				.map((entry) => (entry.message as { id: string }).id);

		return { page, client, done };
	};

	const createSilence = (seconds: number) =>
		Buffer.alloc(Math.round(seconds * 24_000) * 2).toString('base64');

	it('streamed speech → chunks play back to back, audio_done only after playback ends', async () => {
		const { client, done } = await openSpeakerTab();
		gateway.send(client, {
			type: 'audio',
			id: 'clip-a',
			base64: createSilence(0.4),
			isLast: false,
		});
		gateway.send(client, {
			type: 'audio',
			id: 'clip-a',
			base64: createSilence(0.4),
			isLast: false,
		});
		const ended = Date.now();
		gateway.send(client, { type: 'audio', id: 'clip-a', base64: '', isLast: true });

		await waitUntil(() => done().includes('clip-a'), 5000);
		expect(Date.now() - ended).toBeGreaterThanOrEqual(600);
	});

	it('audio_cancel → the clip stops without audio_done, and the next clip plays at once', async () => {
		const { client, done } = await openSpeakerTab();

		for (let i = 0; i < 4; i++) {
			gateway.send(client, {
				type: 'audio',
				id: 'clip-long',
				base64: createSilence(1),
				isLast: false,
			});
		}

		await Bun.sleep(200);
		gateway.send(client, { type: 'audio_cancel', id: 'clip-long' });
		gateway.send(client, {
			type: 'audio',
			id: 'clip-alert',
			base64: createSilence(0.2),
			isLast: false,
		});
		const sent = Date.now();
		gateway.send(client, { type: 'audio', id: 'clip-alert', base64: '', isLast: true });

		await waitUntil(() => done().includes('clip-alert'), 5000);
		expect(Date.now() - sent).toBeLessThan(1500);
		await Bun.sleep(300);
		expect(done()).not.toContain('clip-long');
	});

	it("the workstream's sidebar never scrolls sideways: long server, tool, task and agent names stay inside it", async () => {
		const ref = 'store-front/overflow';
		const long = (stem: string) => `${stem}${'x'.repeat(160)}`;
		const listed = store.state.order.flatMap((listedRef) => {
			const session = store.state.sessions[listedRef];

			return session
				? [
						{
							ref: listedRef,
							label: session.label,
							branch: session.branch,
							cwd: session.cwd,
							dirs: session.dirs,
							isPinned: session.isPinned,
						},
					]
				: [];
		});
		store.dispatch({
			type: 'worktrees',
			worktrees: [
				...listed,
				{
					ref,
					label: ref,
					branch: `crew/${ref}`,
					cwd: long('/w/store-front/overflow/'),
					dirs: [long('/w/store-front/overflow/store-api/')],
					isPinned: false,
				},
			],
		});
		store.dispatch({ type: 'activate', ref });
		await waitUntil(() => store.state.sessions[ref]?.status === 'idle');
		store.dispatch({
			type: 'dev_servers',
			ref,
			servers: [
				{
					name: long('web-'),
					port: 51050,
					url: `http://${long('store-front-overflow-')}.localhost:51050`,
					state: 'running',
					detail: null,
				},
			],
			isSettled: true,
		});
		store.dispatch({
			type: 'tools',
			tools: [{ id: 'wide', name: long('tool-'), prompt: long('prompt-') }],
		});
		store.dispatch({ type: 'send', ref, text: 'go' });
		store.dispatch({
			type: 'subagent_started',
			ref,
			taskId: 'ui-wide',
			agentType: long('Explore-'),
			description: long('describe-'),
			isBackground: false,
		});
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref } });

		for (const viewport of [
			{ width: 1440, height: 900 },
			{ width: 1024, height: 768 },
		]) {
			const context = await browser.newContext({ permissions: ['microphone'], viewport });
			const page = await context.newPage();
			watchErrors(page);
			await page.goto(`http://localhost:${gateway.port}/login?token=${TOKEN}`);
			await page.goto(`http://localhost:${gateway.port}/voice`);
			await page.locator('[aria-label="sub-agents"]').waitFor({ timeout: 5000 });
			await page.locator('[aria-label="dev servers"] [data-server]').waitFor({ timeout: 5000 });
			await page.locator('.ws-tool').first().waitFor({ timeout: 5000 });
			const panels = await page.locator('.ws-side').evaluate((element) => ({
				scroll: element.scrollWidth,
				client: element.clientWidth,
				width: element.getBoundingClientRect().width,
			}));
			const split = await page.locator('.ws-cols').evaluate((element) => element.clientWidth);

			expect(panels.scroll).toBeLessThanOrEqual(panels.client);
			// The panels keep their column: the stream is not squeezed by them.
			expect(panels.width).toBeLessThan(split / 2);
			await context.close();
		}

		store.dispatch({ type: 'subagent_ended', ref, taskId: 'ui-wide' });
		store.dispatch({ type: 'interrupt', ref });
		store.dispatch({ type: 'deactivate', ref });
		store.dispatch({ type: 'worktrees', worktrees: listed });
	}, 30_000);

	it('panel buttons dispatch the same dev actions as voice; Fix shows only with an offer', async () => {
		const { context, page } = await signIn();
		store.dispatch({
			type: 'dev_servers',
			ref: 'checkout-api/main',
			servers: [{ name: 'worker', port: 0, url: null, state: 'died', detail: null }],
			isSettled: true,
		});
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'checkout-api/main' } });
		const panel = page.locator('[aria-label="dev servers"]');
		await panel.getByRole('button', { name: 'Restart' }).waitFor({ timeout: 5000 });
		expect(await panel.getByRole('button', { name: /^Fix/ }).count()).toBe(0);

		await panel.getByRole('button', { name: 'Restart' }).click();
		await waitUntil(() =>
			received.some(
				(entry) => entry.message.type === 'action' && entry.message.action.type === 'dev_restart',
			),
		);

		store.dispatch({
			type: 'dev_offer',
			offer: { ref: 'checkout-api/main', servers: ['worker'], at: Date.now() },
		});
		const fix = panel.getByRole('button', { name: /^Fix worker/ });
		await fix.waitFor({ timeout: 5000 });
		await fix.click();
		await waitUntil(() =>
			received.some(
				(entry) =>
					entry.message.type === 'action' &&
					entry.message.action.type === 'fix_dev' &&
					entry.message.action.ref === 'checkout-api/main',
			),
		);
		await waitUntil(() => store.state.devOffer === null);
		await fix.waitFor({ state: 'detached', timeout: 5000 });

		await panel.getByRole('button', { name: 'Stop' }).click();
		await waitUntil(() =>
			received.some(
				(entry) => entry.message.type === 'action' && entry.message.action.type === 'dev_stop',
			),
		);
		await panel.getByRole('button', { name: /^Start/ }).waitFor({ timeout: 5000 });
		await context.close();
	}, 20_000);

	it('press while speech plays → it stops at once and is never reported done', async () => {
		const { client, page, done } = await openSpeakerTab();

		for (let i = 0; i < 3; i++) {
			gateway.send(client, {
				type: 'audio',
				id: 'clip-talk',
				base64: createSilence(1),
				isLast: false,
			});
		}

		gateway.send(client, { type: 'audio', id: 'clip-talk', base64: '', isLast: true });
		await Bun.sleep(200);
		await page.keyboard.down('Space');
		await Bun.sleep(300);
		await page.keyboard.up('Space');
		await Bun.sleep(3500);
		expect(done()).not.toContain('clip-talk');
		await page.context().close();
	}, 20_000);

	it('opening an inactive session only shows it: no input box, and its Activate is what starts it', async () => {
		store.dispatch({
			type: 'worktrees',
			worktrees: [
				createWorktree('setup', true),
				createWorktree('store-front/main'),
				createWorktree('checkout-api/main'),
				createWorktree('admin/main'),
			],
		});
		store.dispatch({ type: 'switch_view', view: { kind: 'activate' } });
		const { context, page } = await signIn();
		const before = effects.length;
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'admin/main' } });
		await page.getByText(/^Not active: its history only/).waitFor({ timeout: 5000 });
		expect(store.state.sessions['admin/main']?.status).toBe('stopped');
		expect(effects.slice(before)).not.toContain('worker_start');
		expect(await page.getByLabel('Say or type a command').count()).toBe(0);

		await page.locator('.vo-bar').getByRole('button', { name: 'Activate' }).click();
		await waitUntil(() => store.state.sessions['admin/main']?.status === 'idle');
		expect(effects.slice(before)).toContain('worker_start');
		await page.getByLabel('Say or type a command').waitFor({ timeout: 5000 });
		store.dispatch({ type: 'deactivate', ref: 'admin/main' });
		await context.close();
	}, 20_000);

	it('New → New session: a dialog; crew makes it on that machine with its folder and name, and its activation waits for it', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'active' } });
		const { context, page } = await signIn();
		await page.locator('.vo-top').getByRole('button', { name: 'New' }).click();
		await page.getByRole('menuitem', { name: /New session/ }).click();
		const dialog = page.getByRole('dialog', { name: 'New session' });
		const form = dialog.getByRole('form', { name: /New session on/ });
		await form.getByRole('textbox', { name: 'Folder' }).fill('~/notes');
		await form.getByRole('textbox', { name: 'Name' }).fill('research');
		await form.getByRole('button', { name: 'Start session' }).click();

		const started = page.locator('.vo-notice', { hasText: /^Started research on / });
		await started.waitFor({ timeout: 5000 });
		expect(await dialog.count()).toBe(0);
		// It is news for a moment, not a banner that stays.
		await started.waitFor({ state: 'detached', timeout: 8000 });
		const made = crew.calls.filter((call) => call.command.type === 'chat_add').at(-1);
		expect(made?.command).toEqual({ type: 'chat_add', dir: '~/notes', name: 'research' });
		await waitUntil(() =>
			store.state.pendingActivations.some((pending) => pending.ref.startsWith('chat/')),
		);
		await context.close();
	}, 20_000);

	it("a plain session's page → Remove asks first; Keep it runs nothing; Remove stops it, crew drops it, its name goes, back to Active", async () => {
		const chat: WorktreeInfo = {
			...createWorktree('chat/3fa9c1'),
			label: 'research',
			branch: '',
			isChat: true,
			chatName: 'research',
		};
		const others = Object.values(store.state.sessions)
			.filter((session) => !session.ref.startsWith('chat/'))
			.map((session) => ({
				ref: session.ref,
				label: session.label,
				branch: session.branch,
				cwd: session.cwd,
				dirs: session.dirs,
				isPinned: session.isPinned,
			}));
		store.dispatch({ type: 'worktrees', worktrees: [...others, chat] });
		store.dispatch({ type: 'activate', ref: 'chat/3fa9c1' });
		store.dispatch({ type: 'set_mode', ref: 'chat/3fa9c1', mode: 'plan', by: 'page' });
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'chat/3fa9c1' } });
		const { context, page } = await signIn();
		const head = page.locator('.vo-head');
		const removes = () => crew.calls.filter((call) => call.command.type === 'chat_rm').length;
		const before = removes();

		await head.getByRole('button', { name: 'Remove', exact: true }).click();
		await head.getByRole('button', { name: 'Keep it' }).click();
		expect(removes()).toBe(before);

		await head.getByRole('button', { name: 'Remove', exact: true }).click();
		await head.getByRole('button', { name: 'Remove: its folder stays' }).click();
		await waitUntil(() => store.state.view.kind === 'active');
		expect(crew.calls.filter((call) => call.command.type === 'chat_rm').at(-1)?.command).toEqual({
			type: 'chat_rm',
			id: 'chat/3fa9c1',
		});
		expect(store.state.active).not.toContain('chat/3fa9c1');
		expect(store.state.names['chat/3fa9c1']).toBeUndefined();
		expect(store.state.modes['chat/3fa9c1']).toBeUndefined();
		await context.close();
	}, 20_000);

	it('New session with a name another session has → refused in the dialog, crew never asked', async () => {
		store.dispatch({ type: 'rename_session', ref: 'checkout-api/main', name: 'checkout' });
		store.dispatch({ type: 'switch_view', view: { kind: 'active' } });
		const { context, page } = await signIn();

		try {
			const before = crew.calls.filter((call) => call.command.type === 'chat_add').length;
			await page.locator('.vo-new').click();
			await page.getByRole('menuitem', { name: /New session/ }).click();
			const form = page.getByRole('form', { name: /New session on/ });
			await form.getByRole('textbox', { name: 'Name' }).fill('Checkout');
			await form.getByRole('button', { name: 'Start session' }).click();

			await form.getByRole('alert').getByText('A session is already called Checkout.').waitFor({
				timeout: 5000,
			});
			expect(crew.calls.filter((call) => call.command.type === 'chat_add').length).toBe(before);
			await page.keyboard.press('Escape');
			// Focus is back on New, which opened it (the menu item is gone by then).
			await page.waitForFunction(() => document.activeElement?.matches('.vo-new') === true);
		} finally {
			// A taken name left behind would refuse it in every test after this one.
			store.dispatch({ type: 'rename_session', ref: 'checkout-api/main', name: '' });
			await context.close();
		}
	}, 20_000);

	it("Activate → New session in a folder that is not there: crew's reason, nothing activated", async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'activate' } });
		const { context, page } = await signIn();
		const before = store.state.pendingActivations.length;
		await page
			.locator('section[aria-label="Machines"]')
			.getByRole('button', { name: 'New session' })
			.first()
			.click();
		const form = page.getByRole('form', { name: /New session on/ });
		await form.getByRole('textbox', { name: 'Folder' }).fill('/missing/place');
		await form.getByRole('button', { name: 'Start session' }).click();

		// The dialog stays open with crew's own words; Cancel leaves without a line.
		await form.getByText(/no folder \/missing\/place/).waitFor({ timeout: 5000 });
		expect(store.state.pendingActivations.length).toBe(before);
		await form.getByRole('button', { name: 'Cancel' }).click();
		await page.getByRole('dialog', { name: 'New session' }).waitFor({ state: 'detached' });
		expect(await page.locator('.vo-notice', { hasText: 'Started' }).count()).toBe(0);
		await context.close();
	}, 20_000);

	it("crew's server stops under an open page → the banner says how to start it; it reconnects, gets a fresh snapshot, clicks reach the new server", async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'active' } });
		const { context, page } = await signIn();
		const previousPort = gateway.port;
		gateway.stop();
		const banner = page.locator('.conn', { hasText: "crew's server stopped" });
		await banner.waitFor({ timeout: 5000 });
		expect(await banner.innerText()).toContain('run crew in a terminal');

		store.dispatch({
			type: 'rename_session',
			ref: 'checkout-api/main',
			name: 'retry backoff after restart',
		});
		gateway = startServer(previousPort);
		await page.getByText('retry backoff after restart').first().waitFor({ timeout: 15_000 });
		await banner.waitFor({ state: 'detached', timeout: 5000 });

		const before = received.length;
		await page.locator('.ws-home-row[data-ref="checkout-api/main"] .ws-home-open').click();
		await waitUntil(() =>
			received
				.slice(before)
				.some(
					(entry) => entry.message.type === 'action' && entry.message.action.type === 'switch_view',
				),
		);
		// The store is shared: later tests read this session by its ref.
		store.dispatch({ type: 'rename_session', ref: 'checkout-api/main', name: '' });
		await context.close();
	}, 40_000);

	it('a deep link reloads onto its screen: /voice/settings and /voice/session/<ref> switch the view', async () => {
		const { context, page } = await signIn();
		await page.goto(`http://localhost:${gateway.port}/voice/settings`);
		await waitUntil(() => store.state.view.kind === 'settings');
		await page.locator('section[aria-label="Voice OS settings"]').waitFor({ timeout: 5000 });

		await page.goto(`http://localhost:${gateway.port}/voice/session/checkout-api/main`);
		await waitUntil(
			() => store.state.view.kind === 'session' && store.state.view.ref === 'checkout-api/main',
		);
		await page.locator('.vo-head .m', { hasText: 'checkout-api/main' }).waitFor({ timeout: 5000 });
		await page.reload();
		await page.locator('.vo-head .m', { hasText: 'checkout-api/main' }).waitFor({ timeout: 5000 });
		await context.close();
	}, 20_000);

	it('leaving Voice OS stops listening: the crew mark goes Home and the stream is closed', async () => {
		const { context, page, client } = await openMicTab();
		await chooseMode(page, 'Hands-free');
		await waitUntil(() => listFromClient(client, 'listen_start').length === 1);

		await page.locator('.vo-brand').click();
		await page.getByRole('main', { name: 'Home' }).waitFor({ timeout: 5000 });
		await waitUntil(() => listFromClient(client, 'listen_stop').length >= 1);
		expect(new URL(page.url()).pathname).toBe('/');
		await context.close();
	}, 20_000);
});

describe('active', () => {
	const REMOTE = 'vm1:api/main';

	const readRowRefs = (page: Page): Promise<(string | null)[]> =>
		page
			.locator('.ws-home-row')
			.evaluateAll((rows) => rows.map((row) => row.getAttribute('data-ref')));

	const readTabs = (page: Page): Promise<string[]> =>
		page.locator('.vo-tab[data-ref]').allInnerTexts();

	beforeAll(() => {
		for (const ref of [...store.state.active]) {
			store.dispatch({ type: 'deactivate', ref });
		}

		store.dispatch({ type: 'machines', machines: [{ id: 'vm1', host: 'vm1', name: 'Build box' }] });
		store.dispatch({
			type: 'worktrees',
			worktrees: [
				createWorktree('setup', true),
				createWorktree('store-front/main'),
				createWorktree('checkout-api/main'),
				// Another machine's session is labelled as that machine knows it.
				{ ...createWorktree(REMOTE), label: 'api/main' },
			],
		});
		store.dispatch({ type: 'machine_resynced', id: 'vm1', inputs: [] });
	});

	it('nothing activated → Home still lists every workstream, each with Activate; Activate starts it in place', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'active' } });
		const { context, page } = await signIn();
		const row = page.locator('.ws-home-row[data-ref="store-front/main"]');

		await row.waitFor({ timeout: 5000 });
		expect(await page.locator('.ws-home-row.off').count()).toBe(3);
		await row.getByRole('button', { name: 'Activate' }).click();
		await waitUntil(() => isActive(store.state, 'store-front/main'));
		await page.locator('.vo-tab[data-ref="store-front/main"]').waitFor({ timeout: 5000 });
		expect(store.state.view).toEqual({ kind: 'active' });
		store.dispatch({ type: 'deactivate', ref: 'store-front/main' });
		await context.close();
	}, 20_000);

	it("another machine's dev server log is read there, and Restart restarts that machine's worktree", async () => {
		store.dispatch({ type: 'activate', ref: REMOTE });
		store.dispatch({
			type: 'dev_servers',
			ref: REMOTE,
			isSettled: true,
			servers: [{ name: 'api', port: 4121, url: null, state: 'died', detail: null }],
		});
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: REMOTE } });
		const { context, page } = await signIn();

		try {
			const mark = received.length;
			await page.getByRole('button', { name: 'api logs' }).click();
			await waitUntil(() =>
				crew.calls.some(
					(call) =>
						call.machine === 'vm1' &&
						call.command.type === 'dev_logs' &&
						call.command.ref === 'api/main',
				),
			);
			await page
				.getByRole('dialog', { name: 'dev server logs' })
				.getByRole('button', { name: 'Restart dev servers' })
				.click();
			await waitUntil(() =>
				received
					.slice(mark)
					.some(
						(entry) =>
							entry.message.type === 'action' &&
							entry.message.action.type === 'dev_restart' &&
							entry.message.action.ref === REMOTE,
					),
			);
		} finally {
			store.dispatch({ type: 'dev_servers', ref: REMOTE, isSettled: true, servers: [] });
			store.dispatch({ type: 'deactivate', ref: REMOTE });
			await context.close();
		}
	}, 20_000);

	it('Home → a machine card opens its page; New → a machine opens its page too; its New session starts on it', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'active' } });
		const { context, page } = await signIn();
		await page.locator('.vo-machine-card[data-machine="vm1"]').click();
		await waitUntil(
			() => store.state.view.kind === 'activate' && store.state.view.machine === 'vm1',
		);
		await page.locator('.vo-machine-page h1', { hasText: 'Build box' }).waitFor({ timeout: 5000 });

		store.dispatch({ type: 'switch_view', view: { kind: 'active' } });
		await page.locator('.vo-top').getByRole('button', { name: 'New' }).click();
		await page.getByRole('menuitem', { name: /This Mac/ }).click();
		await waitUntil(
			() => store.state.view.kind === 'activate' && store.state.view.machine === 'local',
		);
		await page.locator('.vo-machine-page h1', { hasText: 'This Mac' }).waitFor({ timeout: 5000 });

		store.dispatch({ type: 'switch_view', view: { kind: 'activate', machine: 'vm1' } });
		await page.getByRole('button', { name: 'New session on Build box' }).click();
		const dialog = page.getByRole('dialog', { name: 'New session' });
		await dialog.getByRole('form', { name: 'New session on Build box' }).waitFor({ timeout: 5000 });
		expect(
			await dialog.getByRole('button', { name: 'Build box' }).getAttribute('aria-pressed'),
		).toBe('true');
		await page.keyboard.press('Escape');
		await dialog.waitFor({ state: 'detached', timeout: 5000 });
		// Esc closed the dialog only: the page stayed on the machine.
		expect(store.state.view).toEqual({ kind: 'activate', machine: 'vm1' });
		await context.close();
	}, 20_000);

	it('the New menu by keyboard: arrows and Enter pick; Esc closes it only, focus back on New', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'activate', machine: 'vm1' } });
		const { context, page } = await signIn();
		const button = page.locator('.vo-top').getByRole('button', { name: 'New' });
		await button.click();
		await page.getByRole('menu', { name: 'New' }).waitFor({ timeout: 5000 });
		await page.keyboard.press('ArrowDown');
		await page.keyboard.press('Enter');
		await waitUntil(
			() =>
				store.state.view.kind === 'activate' &&
				!('machine' in store.state.view && store.state.view.machine),
		);
		// The address follows the view: wait for it before the server moves on, so the page never
		// sends the old screen back.
		await page.waitForURL(/\/voice\/activate$/);

		store.dispatch({ type: 'switch_view', view: { kind: 'activate', machine: 'vm1' } });
		await page.waitForURL(/\/voice\/activate\/vm1$/);
		await button.click();
		await page.getByRole('menu', { name: 'New' }).waitFor({ timeout: 5000 });
		const mark = received.length;
		await page.keyboard.press('Escape');
		await page.getByRole('menu', { name: 'New' }).waitFor({ state: 'detached', timeout: 5000 });
		expect(await button.evaluate((element) => element === document.activeElement)).toBe(true);

		// The machine page's switcher moves every tab: the view carries the machine.
		await page.locator('.vb-switch').getByRole('button', { name: 'This Mac' }).click();
		await waitUntil(
			() => store.state.view.kind === 'activate' && store.state.view.machine === 'local',
		);
		// The socket keeps order: the switcher's is the only screen change since Esc, so Esc sent none.
		expect(
			received
				.slice(mark)
				.filter(
					(entry) => entry.message.type === 'action' && entry.message.action.type === 'switch_view',
				)
				.map((entry) => (entry.message as { action: unknown }).action),
		).toEqual([{ type: 'switch_view', view: { kind: 'activate', machine: 'local' } }]);
		await context.close();
	}, 20_000);

	it('"New" → Activate a workstream: every workstream by machine; Activate gives it a tab and a row without leaving the page', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'active' } });
		const { context, page } = await signIn();
		await page.locator('.vo-top').getByRole('button', { name: 'New' }).click();
		await page.getByRole('menuitem', { name: /Activate a workstream/ }).click();
		await page.locator('section[aria-label="Machines"]').waitFor({ timeout: 5000 });
		await page.locator('.vb-machine b').nth(1).waitFor({ timeout: 5000 });

		expect(await page.locator('.vb-machine b').allInnerTexts()).toEqual(['This Mac', 'Build box']);
		expect(await page.locator('.vb-lib [data-ref="setup"]').count()).toBe(0);
		const row = page.locator('.vb-lib .box-row[data-ref="store-front/main"]');
		await row.getByRole('button', { name: 'Activate' }).click();
		await waitUntil(() => isActive(store.state, 'store-front/main'));
		await page.locator('.vo-tab[data-ref="store-front/main"]').waitFor({ timeout: 5000 });
		await row.locator('.chip', { hasText: 'active' }).waitFor({ timeout: 5000 });
		expect(store.state.view).toEqual({ kind: 'activate' });

		await page.getByLabel('Find a workstream or topic').fill('api');
		expect(await page.locator('.vb-machine b').allInnerTexts()).toEqual(['This Mac', 'Build box']);
		await page.getByLabel('Find a workstream or topic').fill('store');
		expect(await page.locator('.vb-machine b').allInnerTexts()).toEqual(['This Mac']);
		await context.close();
	}, 20_000);

	it('Home → every workstream, from every machine, under its project; another machine named; the tabs in the order activated', async () => {
		store.dispatch({ type: 'activate', ref: REMOTE });
		store.dispatch({ type: 'switch_view', view: { kind: 'active' } });
		const { context, page } = await signIn();
		await page.locator(`.ws-home-row[data-ref="${REMOTE}"]`).waitFor({ timeout: 5000 });

		expect(await readRowRefs(page)).toEqual(['checkout-api/main', 'store-front/main', REMOTE]);
		expect(await page.locator(`.ws-home-row[data-ref="${REMOTE}"]`).innerText()).toContain(
			'Build box',
		);
		expect(await page.locator('.vo-head .vo-lead').innerText()).toBe(
			'3 workstreams in 3 projects.',
		);
		expect(await readTabs(page)).toEqual([
			expect.stringMatching(/main\s*store-front/),
			expect.stringMatching(/main\s*api\s*Build box/),
		]);
		await context.close();
	}, 20_000);

	it('a tab opens its session inside Active; Esc goes back to Active', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'active' } });
		const { context, page } = await signIn();
		await page.locator(`.vo-tab[data-ref="${REMOTE}"]`).click();
		await waitUntil(() => store.state.view.kind === 'session' && store.state.view.ref === REMOTE);
		expect(store.state.view).toEqual({ kind: 'session', ref: REMOTE, from: 'active' });
		await page.locator('.vo-head .m', { hasText: 'api/main' }).waitFor({ timeout: 5000 });

		await page.locator('body').click();
		await page.keyboard.press('Escape');
		await waitUntil(() => store.state.view.kind === 'active');
		await context.close();
	}, 20_000);

	it('an inactive session → its history, no input box; Activate in its header starts it; Deactivate takes it back', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'checkout-api/main' } });
		const { context, page } = await signIn();
		const input = page.getByLabel('Say or type a command');
		await page.locator('.vo-head .m', { hasText: 'checkout-api/main' }).waitFor({ timeout: 5000 });

		// The earlier tests' lines stay readable: inactive is browsable, only not driven.
		expect(await page.locator('.vo-stream .line').count()).toBeGreaterThan(0);
		expect(await input.count()).toBe(0);
		await page
			.locator('.vo-bar')
			.getByText("checkout-api/main isn't active")
			.waitFor({ timeout: 5000 });

		await page.locator('.vo-head').getByRole('button', { name: 'Activate', exact: true }).click();
		await waitUntil(() => isActive(store.state, 'checkout-api/main'));
		await input.waitFor({ timeout: 5000 });

		await page.locator('.vo-head').getByRole('button', { name: 'Deactivate' }).click();
		await waitUntil(() => !isActive(store.state, 'checkout-api/main'));
		await input.waitFor({ state: 'detached', timeout: 5000 });
		expect(store.state.sessions['checkout-api/main']?.status).toBe('stopped');
		await context.close();
	}, 20_000);

	it('an active session whose machine is out of reach → a placeholder row; its Deactivate lets it go', async () => {
		store.dispatch({ type: 'machine_status', id: 'vm1', status: 'unreachable' });
		store.dispatch({ type: 'active_loaded', refs: ['vm1:api/wrk2'] });
		store.dispatch({ type: 'switch_view', view: { kind: 'active' } });
		const { context, page } = await signIn();
		const placeholder = page.locator('.ws-home-row.missing[data-ref="vm1:api/wrk2"]');

		await placeholder.waitFor({ timeout: 5000 });
		expect(await placeholder.innerText()).toContain('api/wrk2 · Build box out of reach');
		await placeholder.getByRole('button', { name: 'Deactivate' }).click();
		await waitUntil(() => !store.state.active.includes('vm1:api/wrk2'));
		await placeholder.waitFor({ state: 'detached', timeout: 5000 });
		store.dispatch({ type: 'machine_resynced', id: 'vm1', inputs: [] });
		await context.close();
	}, 20_000);

	it('a remote that dropped → the state row says so; a crash → "Claude stopped unexpectedly" and Restart starts it', async () => {
		store.dispatch({ type: 'machine_status', id: 'vm1', status: 'unreachable' });
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: REMOTE } });
		const { context, page } = await signIn();
		await page.locator('.vs-state', { hasText: 'Build box dropped' }).waitFor({ timeout: 5000 });
		store.dispatch({ type: 'machine_resynced', id: 'vm1', inputs: [] });

		await ensureIdle('store-front/main');
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		store.dispatch({ type: 'worker_exited', ref: 'store-front/main', error: 'exit 1' });
		const crash = page.locator('.vs-state.crit');
		await crash.getByText('Claude stopped unexpectedly').waitFor({ timeout: 5000 });
		await crash.getByRole('button', { name: 'Restart' }).click();
		await waitUntil(() => store.state.sessions['store-front/main']?.status === 'idle');
		await crash.waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	}, 20_000);

	it('a moment above the spoken line: "Sent to X. Switch there?" → Switch goes there; "For X?" → settle_target', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'active' } });
		const { context, page } = await signIn();
		store.dispatch({ type: 'offer_switch', ref: 'store-front/main' });
		const offer = page.locator('.vo-offer');
		await offer.getByText('Sent to store-front/main. Switch there?').waitFor({ timeout: 5000 });
		await offer.getByRole('button', { name: 'Switch' }).click();
		await waitUntil(
			() => store.state.view.kind === 'session' && store.state.view.ref === 'store-front/main',
		);

		store.dispatch({
			type: 'ask_which',
			ref: REMOTE,
			screen: 'store-front/main',
			text: 'run the tests',
		});
		await offer.getByText('For api/main?').waitFor({ timeout: 5000 });
		const before = received.length;
		await offer.getByRole('button', { name: 'No, here' }).click();
		await waitUntil(() =>
			received
				.slice(before)
				.some(
					(entry) =>
						entry.message.type === 'action' &&
						entry.message.action.type === 'settle_target' &&
						!entry.message.action.toTarget,
				),
		);
		await context.close();
	}, 20_000);

	it("settings: the gear opens them; a listening mode chosen there is the voice bar's too", async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'active' } });
		const { context, page } = await signIn();
		await page.getByRole('button', { name: 'Voice OS settings' }).click();
		await waitUntil(() => store.state.view.kind === 'settings');
		const settings = page.locator('section[aria-label="Voice OS settings"]');
		await settings.waitFor({ timeout: 5000 });
		expect(await settings.innerText()).toContain('Build box');

		// The gear became the Settings tab; the side menu reaches every section.
		await page.locator('.vo-top .vo-settings', { hasText: 'Settings' }).waitFor({ timeout: 5000 });
		const nav = settings.getByRole('navigation', { name: 'Settings sections' });
		await nav.getByRole('button', { name: 'Keys' }).click();
		// The page scrolled to it, and the menu marks it.
		await page.waitForFunction(() => {
			const rect = document.getElementById('vs-keys')?.getBoundingClientRect();

			return rect !== undefined && rect.top >= 0 && rect.top < window.innerHeight / 2;
		});
		await page.waitForFunction(
			() =>
				document.querySelector('nav[aria-label="Settings sections"] button[aria-current="true"]')
					?.textContent === 'Keys',
		);
		// Scrolled back up by hand, not through the menu: the menu follows the page.
		await page.evaluate(() => document.getElementById('vs-listening')?.scrollIntoView());
		await page.waitForFunction(
			() =>
				document.querySelector('nav[aria-label="Settings sections"] button[aria-current="true"]')
					?.textContent === 'Listening',
		);

		await settings.getByRole('button', { name: /^Dictation/ }).click();
		expect(await readMode(page)).toBe('dictation');
		await settings.getByRole('button', { name: /^Push to talk/ }).click();
		expect(await readMode(page)).toBe('push');

		await settings.getByRole('button', { name: 'Mute voice' }).click();
		await waitUntil(() => store.state.voiceOff);
		await settings.locator('#vs-voice').getByRole('button', { name: 'Turn voice on' }).click();
		await waitUntil(() => !store.state.voiceOff);
		await context.close();
	}, 20_000);

	it("settings → Discord: the messages channel is picked from the server's channels and saved through crew", async () => {
		store.dispatch({
			type: 'discord_presence',
			presence: {
				isConnected: true,
				isOwnerIn: true,
				isHearing: true,
				channelName: 'Voice OS',
				mode: 'hands-free',
			},
		});
		store.dispatch({ type: 'switch_view', view: { kind: 'settings' } });
		const { context, page } = await signIn();
		const picker = page.getByRole('combobox', { name: 'Messages channel' });
		await picker.waitFor({ timeout: 5000 });
		await picker
			.locator('option', { hasText: '#general' })
			.waitFor({ state: 'attached', timeout: 5000 });

		expect(await picker.locator('option').allInnerTexts()).toEqual(["Voice OS's chat", '#general']);
		expect(await picker.inputValue()).toBe('1001');
		await picker.selectOption('voice');
		await waitUntil(() =>
			crew.calls.some(
				(call) => call.command.type === 'discord_text_channel' && call.command.channel === 'voice',
			),
		);

		store.dispatch({ type: 'discord_presence', presence: null });
		await context.close();
	}, 20_000);

	it('"Not now" → the sheet closes and Voice OS stays, its keys notice kept; the server dropping stacks its banner with it, never over it', async () => {
		store.dispatch({ type: 'setup', missing: ['/k/anthropic.key', '/k/soniox.key'] });
		store.dispatch({ type: 'switch_view', view: { kind: 'active' } });

		for (const viewport of [
			{ width: 1280, height: 800 },
			{ width: 390, height: 844 },
		]) {
			const context = await browser.newContext({ permissions: ['microphone'], viewport });
			const page = await context.newPage();
			watchErrors(page);
			await page.goto(`http://localhost:${gateway.port}/login?token=${TOKEN}`);
			await page.goto(`http://localhost:${gateway.port}/voice`);
			const sheet = page.getByRole('dialog', { name: 'Before you talk' });
			await sheet.waitFor({ timeout: 5000 });
			await sheet.getByRole('button', { name: 'Not now' }).click();
			await sheet.waitFor({ state: 'detached', timeout: 5000 });

			expect(new URL(page.url()).pathname).toBe('/voice');
			const notice = page.locator('.vo-notice', { hasText: 'Voice is off until its keys are set' });
			await notice.getByRole('button', { name: 'Add them' }).waitFor({ timeout: 5000 });

			const previousPort = gateway.port;
			gateway.stop();
			const banner = page.locator('.conn', { hasText: "crew's server stopped" });
			await banner.waitFor({ timeout: 5000 });
			const [bannerBox, noticeBox] = await Promise.all([
				banner.boundingBox(),
				notice.boundingBox(),
			]);
			expect(bannerBox && noticeBox && bannerBox.y + bannerBox.height <= noticeBox.y + 0.5).toBe(
				true,
			);
			expect(bannerBox && bannerBox.x >= 0 && bannerBox.x + bannerBox.width <= viewport.width).toBe(
				true,
			);

			gateway = startServer(previousPort);
			await banner.waitFor({ state: 'detached', timeout: 15_000 });

			// The reload a server restart brings: "Not now" still holds for this tab — the notice,
			// shown only while the sheet is closed, is what the page opens on.
			await page.reload();
			await notice.getByRole('button', { name: 'Add them' }).waitFor({ timeout: 5000 });
			expect(await sheet.count()).toBe(0);
			await context.close();
		}

		store.dispatch({ type: 'setup', missing: [] });
	}, 60_000);

	it('a key Voice OS lacks → "Before you talk"; a rejected key says crew\'s own words and saves nothing', async () => {
		store.dispatch({ type: 'setup', missing: ['/k/anthropic.key'] });
		store.dispatch({ type: 'switch_view', view: { kind: 'active' } });
		const { context, page } = await signIn();
		const sheet = page.getByRole('dialog', { name: 'Before you talk' });
		await sheet.waitFor({ timeout: 5000 });
		await sheet.getByPlaceholder('sk-ant-…').fill('sess-not-an-api-key');
		await sheet.getByRole('button', { name: 'Start Voice OS' }).click();
		await sheet.getByText('rejected that key').waitFor({ timeout: 5000 });

		await sheet.getByPlaceholder('sk-ant-…').fill('sk-ant-api03-good');
		await sheet.getByRole('button', { name: 'Start Voice OS' }).click();
		await sheet.waitFor({ state: 'detached', timeout: 5000 });
		expect(crew.calls.filter((call) => call.command.type === 'keys_set')).toHaveLength(2);
		store.dispatch({ type: 'setup', missing: [] });
		await context.close();
	}, 20_000);
});

describe('named sessions', () => {
	const REMOTE = 'vm1:api/main';

	it("rename in a session's header → the name on its tab, its row and its header; the ref on hover; empty clears it", async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: REMOTE } });
		const { context, page } = await signIn();

		await page.locator('.vo-head').getByRole('button', { name: 'Rename' }).click();
		await page.getByLabel('session name').fill('voice os dev');
		await page.getByLabel('session name').press('Enter');
		await waitUntil(() => store.state.names[REMOTE] === 'voice os dev');

		await page.locator('.vo-head .m', { hasText: 'voice os dev' }).waitFor({ timeout: 5000 });
		expect(await page.locator('.vo-head .m').getAttribute('title')).toBe(REMOTE);
		// A name stands alone: no machine beside it.
		expect(await page.locator(`.vo-tab[data-ref="${REMOTE}"]`).innerText()).toBe('voice os dev');

		await page.locator('.vo-head').getByRole('button', { name: 'Rename' }).click();
		await page.getByLabel('session name').fill('');
		await page.getByLabel('session name').press('Enter');
		await waitUntil(() => store.state.names[REMOTE] === undefined);
		await context.close();
	}, 20_000);
});

describe('layout', () => {
	it('a session at 1440×900: only the history scrolls; header, panels and the voice bar stay put', async () => {
		store.dispatch({ type: 'activate', ref: 'store-front/main' });
		await ensureIdle('store-front/main');

		for (let index = 0; index < 120; index++) {
			store.dispatch({
				type: 'assistant_text',
				ref: 'store-front/main',
				text: `layout line ${index}`,
			});
		}

		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		const { context, page } = await signIn();
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.getByText('layout line 119').waitFor({ timeout: 5000 });

		const sizes = await page.evaluate(() => {
			const stream = document.querySelector('.vo-stream') as HTMLElement;
			const bar = document.querySelector('.vo-bar') as HTMLElement;

			return {
				pageScrolls: document.scrollingElement
					? document.scrollingElement.scrollHeight > window.innerHeight
					: false,
				streamScrolls: stream.scrollHeight > stream.clientHeight,
				barBottom: Math.round(bar.getBoundingClientRect().bottom),
				headTop: Math.round(
					(document.querySelector('.vo-head') as HTMLElement).getBoundingClientRect().top,
				),
			};
		});

		expect(sizes).toMatchObject({ pageScrolls: false, streamScrolls: true, barBottom: 900 });
		await page.locator('.vo-stream').hover();
		await page.mouse.wheel(0, -2000);
		await Bun.sleep(200);
		expect(
			await page.evaluate(() =>
				Math.round((document.querySelector('.vo-head') as HTMLElement).getBoundingClientRect().top),
			),
		).toBe(sizes.headTop);
		await context.close();
	}, 20_000);

	it('a narrow window (390, loaded wide): one column, nothing wider than the screen, the voice bar docked, the mode menu stepped aside', async () => {
		// Enough active tabs to overflow 390px whatever earlier tests left active; taken back after.
		const listed = store.state.order.flatMap((ref) => {
			const session = store.state.sessions[ref];

			return session && !ref.includes(':')
				? [
						{
							ref,
							label: session.label,
							branch: session.branch,
							cwd: session.cwd,
							dirs: session.dirs,
							isPinned: session.isPinned,
						},
					]
				: [];
		});
		const extra = [1, 2, 3, 4].map((n) => `store-front/a-long-feature-branch-${n}`);
		store.dispatch({
			type: 'worktrees',
			worktrees: [...listed, ...extra.map((ref) => createWorktree(ref))],
		});

		for (const ref of extra) {
			store.dispatch({ type: 'activate', ref });
		}

		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		// Loaded wide, then narrowed: the desktop arrangement at 390. A page that opens that narrow is
		// a phone, and gets the phone's own layout (the phone block).
		const context = await browser.newContext({ permissions: ['microphone'], hasTouch: true });
		const page = await context.newPage();
		watchErrors(page);
		await page.goto(`http://localhost:${gateway.port}/login?token=${TOKEN}`);
		await page.goto(`http://localhost:${gateway.port}/voice`);
		await page.setViewportSize({ width: 390, height: 844 });
		await page.locator('.vo-head h1').waitFor({ timeout: 5000 });

		const layout = await page.evaluate(() => ({
			width: document.documentElement.scrollWidth,
			split: getComputedStyle(
				document.querySelector('.ws-cols') as HTMLElement,
			).gridTemplateColumns.split(' ').length,
			barBottom: Math.round(
				(document.querySelector('.vo-bar') as HTMLElement).getBoundingClientRect().bottom,
			),
			mode: getComputedStyle(document.querySelector('.mode-wrap') as HTMLElement).display,
		}));

		expect(layout).toEqual({ width: 390, split: 1, barBottom: 844, mode: 'none' });

		// The active tabs scroll; "New" stays in the bar, on top, whatever they add up to.
		const add = await page.evaluate(() => {
			const button = document.querySelector('.vo-new') as HTMLElement;
			const rect = button.getBoundingClientRect();
			const tabs = document.querySelector('.vo-tabs') as HTMLElement;

			return {
				isOverflowing: tabs.scrollWidth > tabs.clientWidth,
				isInside: rect.left >= 0 && rect.right <= window.innerWidth,
				isOnTop: button.contains(
					document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2),
				),
			};
		});
		expect(add).toEqual({ isOverflowing: true, isInside: true, isOnTop: true });
		await context.close();

		for (const ref of extra) {
			store.dispatch({ type: 'deactivate', ref });
		}

		store.dispatch({ type: 'worktrees', worktrees: listed });
	}, 20_000);
});

describe('attaching files', () => {
	const REF = 'store-front/main';
	// The smallest valid PNG: a 1×1 transparent pixel.
	const PNG_BASE64 =
		'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

	const openSession = async (): Promise<SignedInTab> => {
		await ensureIdle(REF);
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: REF } });

		for (const attachment of store.state.attachments[REF] ?? []) {
			store.dispatch({ type: 'attachment_removed', ref: REF, id: attachment.id });
		}

		return signIn();
	};

	// A paste or drop as the browser makes it: a DataTransfer holding the files.
	const handOver = (
		page: Page,
		kind: 'paste' | 'drop',
		files: { name: string; type: string; base64: string }[],
	) =>
		page.evaluate(
			({ kind, files }) => {
				const data = new DataTransfer();

				for (const file of files) {
					const bytes = Uint8Array.from(atob(file.base64), (char) => char.charCodeAt(0));
					data.items.add(new File([bytes], file.name, { type: file.type }));
				}

				const target = document.querySelector('textarea') ?? document.body;
				const event =
					kind === 'paste'
						? new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
						: new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true });

				target.dispatchEvent(event);
			},
			{ kind, files },
		);

	it('a pasted image → a thumbnail chip on every tab; ✕ takes it off', async () => {
		const { context, page } = await openSession();
		const other = await signIn();
		await takeMainScreen(page);

		await handOver(page, 'paste', [{ name: 'image.png', type: 'image/png', base64: PNG_BASE64 }]);
		await page.locator('.att-chip.thumb img').waitFor({ timeout: 5000 });
		await other.page.locator('.att-chip.thumb img').waitFor({ timeout: 5000 });
		expect(store.state.attachments[REF]?.[0]).toMatchObject({ name: 'image.png', kind: 'image' });

		await page.getByRole('button', { name: 'Remove image.png' }).click();
		await waitUntil(() => !store.state.attachments[REF]);
		await other.page.locator('.att-chip').waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
		await other.context.close();
	}, 20_000);

	it('a dropped file → a chip with its name and size, never its path in the box', async () => {
		const { context, page } = await openSession();
		const field = page.getByRole('textbox', { name: 'Say or type a command' });

		await handOver(page, 'drop', [
			{ name: 'trace, full.log', type: 'text/plain', base64: btoa('x'.repeat(2048)) },
		]);
		await page.locator('.att-chip', { hasText: 'trace, full.log' }).waitFor({ timeout: 5000 });
		expect(await page.locator('.att-chip .att-size').first().textContent()).toBe('2 KB');
		expect(await field.inputValue()).toBe('');
		await context.close();
	}, 20_000);

	it('the paperclip picks files; Enter with no words sends "(attached)"', async () => {
		const { context, page } = await openSession();
		const chooser = page.waitForEvent('filechooser');

		await page.getByRole('button', { name: 'Attach files' }).click();
		await (await chooser).setFiles({
			name: 'report.pdf',
			mimeType: 'application/pdf',
			buffer: Buffer.from('%PDF-1.4 report'),
		});
		await page.locator('.att-chip', { hasText: 'report.pdf' }).waitFor({ timeout: 5000 });

		const before = received.length;
		await page.getByRole('textbox', { name: 'Say or type a command' }).press('Enter');
		await waitUntil(() =>
			received
				.slice(before)
				.some((entry) => entry.message.type === 'utterance' && entry.message.text === '(attached)'),
		);
		await context.close();
	}, 20_000);

	it('words sent with files → the line shows them under it', async () => {
		const { context, page } = await openSession();

		await handOver(page, 'paste', [{ name: 'notes.txt', type: 'text/plain', base64: btoa('hi') }]);
		await waitUntil(() => Boolean(store.state.attachments[REF]));
		store.dispatch({ type: 'send', ref: REF, text: 'what is in this?' });

		const line = page.locator('.line.user', { hasText: 'what is in this?' });
		await line.locator('.att-chip', { hasText: 'notes.txt' }).waitFor({ timeout: 5000 });
		await page.locator('.att-row:not(.sent)').waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	}, 20_000);

	it('Enter while a file still uploads → the words wait, then go once it is in', async () => {
		const { context, page } = await openSession();
		const release = Promise.withResolvers<void>();

		await page.route('**/api/attach*', async (route) => {
			await release.promise;
			await route.continue();
		});
		await handOver(page, 'paste', [{ name: 'slow.txt', type: 'text/plain', base64: btoa('slow') }]);
		await page.locator('.att-chip.uploading', { hasText: 'slow.txt' }).waitFor({ timeout: 5000 });

		const before = received.length;
		const field = page.getByRole('textbox', { name: 'Say or type a command' });
		await field.fill('read this');
		await field.press('Enter');
		await page.getByText('sending once uploaded…').waitFor({ timeout: 5000 });
		await Bun.sleep(200);
		expect(received.slice(before).some((entry) => entry.message.type === 'utterance')).toBe(false);

		release.resolve();
		await waitUntil(() =>
			received
				.slice(before)
				.some((entry) => entry.message.type === 'utterance' && entry.message.text === 'read this'),
		);
		expect(store.state.attachments[REF]?.map((attachment) => attachment.name)).toEqual([
			'slow.txt',
		]);
		await context.close();
	}, 20_000);

	it('eleven files dropped at once → ten go, the last one says why', async () => {
		const { context, page } = await openSession();
		const files = Array.from({ length: 11 }, (_, index) => ({
			name: `f${index}.txt`,
			type: 'text/plain',
			base64: btoa(`file ${index}`),
		}));

		await handOver(page, 'drop', files);
		await page.locator('.att-chip.refused', { hasText: '10 files at most' }).waitFor({
			timeout: 5000,
		});
		await waitUntil(() => store.state.attachments[REF]?.length === 10);
		await context.close();
	}, 20_000);

	it('a refused file takes no room: with one too big, ten more still land', async () => {
		const { context, page } = await openSession();

		await page.evaluate(() => {
			const data = new DataTransfer();
			data.items.add(new File([new Uint8Array(20 * 1024 * 1024 + 1)], 'huge.bin'));

			for (let index = 0; index < 10; index++) {
				data.items.add(new File([`small ${index}`], `s${index}.txt`, { type: 'text/plain' }));
			}

			document.body.dispatchEvent(
				new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }),
			);
		});
		await waitUntil(() => store.state.attachments[REF]?.length === 10);
		expect(await page.locator('.att-chip.refused').allTextContents()).toEqual([
			expect.stringContaining('over 20 MB'),
		]);
		await context.close();
	}, 20_000);

	it('no session on screen → "Open a session to attach files." and nothing uploads', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'active' } });
		const { context, page } = await signIn();
		const before = store.state.attachments;

		await handOver(page, 'drop', [{ name: 'a.txt', type: 'text/plain', base64: btoa('a') }]);
		await page.getByText('Open a session to attach files.').waitFor({ timeout: 5000 });
		expect(store.state.attachments).toBe(before);
		await context.close();
	}, 20_000);

	it('a file over 20 MB → its chip says so; nothing is sent to the server', async () => {
		const { context, page } = await openSession();

		await page.evaluate(() => {
			const data = new DataTransfer();
			data.items.add(new File([new Uint8Array(20 * 1024 * 1024 + 1)], 'huge.bin'));
			document.body.dispatchEvent(
				new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }),
			);
		});
		await page.locator('.att-chip.refused', { hasText: 'over 20 MB' }).waitFor({ timeout: 5000 });
		expect(store.state.attachments[REF]).toBeUndefined();
		await context.close();
	}, 20_000);
});

describe('slash commands', () => {
	const REF = 'store-front/main';

	const openWithCommands = async (): Promise<SignedInTab> => {
		await ensureIdle(REF);
		store.dispatch({
			type: 'commands_listed',
			ref: REF,
			commands: [
				{ name: 'review', description: 'Review a pull request', argumentHint: '<pr>' },
				{ name: 'release-notes', description: 'Write the release notes', argumentHint: '' },
			],
		});
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: REF } });

		return signIn();
	};

	const fieldOf = (page: Page) => page.getByRole('textbox', { name: 'Say or type a command' });

	it('"/" → the session\'s commands, then Voice OS\'s; typing narrows it; Enter fills it in', async () => {
		const { context, page } = await openWithCommands();
		const field = fieldOf(page);

		await field.fill('/');
		const menu = page.getByRole('listbox', { name: 'Commands' });
		await menu.waitFor({ timeout: 5000 });
		expect(await menu.getByRole('option').first().textContent()).toContain('/review');
		expect(await menu.getByText('Voice OS', { exact: true }).count()).toBe(1);

		await field.fill('/rel');
		expect(await menu.getByRole('option').first().textContent()).toContain('/release-notes');
		await field.press('Enter');
		expect(await field.inputValue()).toBe('/release-notes ');
		await menu.waitFor({ state: 'detached', timeout: 5000 });

		await field.fill('/rev');
		await field.press('Escape');
		await menu.waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	}, 20_000);

	it('a skill with words → sent to the session as typed', async () => {
		const { context, page } = await openWithCommands();
		const before = received.length;

		await fieldOf(page).fill('/review 42');
		await fieldOf(page).press('Enter');
		await waitUntil(() =>
			received
				.slice(before)
				.some((entry) => entry.message.type === 'utterance' && entry.message.text === '/review 42'),
		);
		await context.close();
	}, 20_000);

	it('/mute → the mute message and a line; /reload-plugins picked from the menu → the reload action', async () => {
		const { context, page } = await openWithCommands();
		const field = fieldOf(page);
		const before = received.length;

		await field.fill('/mute');
		await field.press('Enter');
		await page.getByText('Muted: only what needs you is said.').waitFor({ timeout: 5000 });

		await field.fill('/reload-p');
		await page.getByRole('option', { name: /reload-plugins/ }).dispatchEvent('mousedown');
		await waitUntil(() =>
			received
				.slice(before)
				.some(
					(entry) =>
						entry.message.type === 'action' &&
						entry.message.action.type === 'reload_session' &&
						entry.message.action.kind === 'plugins',
				),
		);
		expect(
			received
				.slice(before)
				.some((entry) => entry.message.type === 'mute' && entry.message.isMuted),
		).toBe(true);
		expect(received.slice(before).some((entry) => entry.message.type === 'utterance')).toBe(false);
		await context.close();
	}, 20_000);

	it('/update → crew updated on the main, with a restart offered and never done by itself', async () => {
		const { context, page } = await openWithCommands();
		const calls = crew.calls.length;

		await fieldOf(page).fill('/update');
		await fieldOf(page).press('Enter');
		await page.getByRole('button', { name: "Restart crew's server" }).waitFor({ timeout: 10_000 });

		const ran = () => crew.calls.slice(calls).map((call) => `${call.machine}:${call.command.type}`);
		expect(ran()).toEqual(['local:update']);

		await page.getByRole('button', { name: "Restart crew's server" }).click();
		await waitUntil(() => ran().length === 2);
		expect(ran()).toEqual(['local:update', 'local:server_restart']);
		await context.close();
	}, 20_000);

	it('typed whole and sent: /model, /mode, /reload-plugins force and /voice run here, none reaches Claude', async () => {
		const { context, page } = await openWithCommands();
		const field = fieldOf(page);
		const before = received.length;
		const actions = () =>
			received
				.slice(before)
				.flatMap((entry) => (entry.message.type === 'action' ? [entry.message.action] : []));

		for (const text of ['/model opus', '/mode plan', '/reload-plugins force', '/voice off']) {
			await field.fill(text);
			await field.press('Enter');
			await page.waitForFunction(() => document.querySelector('textarea')?.value === '');
		}

		await page.getByText('Voice is off.').waitFor({ timeout: 5000 });
		await waitUntil(() => actions().length >= 4);
		expect(actions()).toEqual([
			{ type: 'set_model', ref: REF, model: 'opus' },
			{ type: 'set_mode', ref: REF, mode: 'plan', by: 'page' },
			{ type: 'reload_session', ref: REF, kind: 'plugins', force: true },
			{ type: 'set_voice_off', voiceOff: true },
		]);
		expect(received.slice(before).some((entry) => entry.message.type === 'utterance')).toBe(false);
		expect(await field.inputValue()).toBe('');

		await field.fill('/voice on');
		await field.press('Enter');
		await waitUntil(() => !store.state.voiceOff);
		store.dispatch({ type: 'set_mode', ref: REF, mode: 'auto', by: 'page' });
		await context.close();
	}, 20_000);

	it("the mode chip: the session's mode left of the box; a pick switches it and the chip follows", async () => {
		const { context, page } = await openWithCommands();
		const chip = page.getByRole('button', { name: /^Permission mode:/ });

		expect(await chip.textContent()).toBe('Auto');
		await chip.click();
		await page.getByRole('menuitemradio', { name: /Plan/ }).click();
		await waitUntil(() => store.state.modes[REF]?.mode === 'plan');
		await page.waitForFunction(
			() => document.querySelector('.perm-chip')?.textContent === 'Plan',
			undefined,
			{ timeout: 5000 },
		);
		expect(await page.getByRole('menu').count()).toBe(0);

		// Skip stands out, on the chip and on the session's tab.
		store.dispatch({ type: 'set_mode', ref: REF, mode: 'skip', by: 'page' });
		await page.locator('.perm-chip.skip').waitFor({ timeout: 5000 });
		expect(await page.locator(`.vo-tab[data-ref="${REF}"] .skip-badge`).count()).toBe(1);

		store.dispatch({ type: 'set_mode', ref: REF, mode: 'auto', by: 'page' });
		await context.close();
	}, 20_000);

	it("the model chip: shown once the session reports its model; its menu is the session's own list, a pick sends that row's id and the chip follows the report", async () => {
		const { context, page } = await openWithCommands();
		const before = received.length;
		const chip = page.locator('.model-chip');

		// No list yet (an older remote, or before it arrives): the model is said, nothing to open.
		store.dispatch({ type: 'models_listed', ref: REF, models: [] });
		store.dispatch({ type: 'session_model', ref: REF, model: 'claude-opus-5-5[1m]' });
		await chip.waitFor({ timeout: 5000 });
		expect(await chip.textContent()).toBe('Opus 5.5 · 1M');
		expect(await page.getByRole('button', { name: /^Model:/ }).count()).toBe(0);

		store.dispatch({
			type: 'models_listed',
			ref: REF,
			models: [
				{
					id: 'default',
					resolved: 'claude-opus-5-5',
					name: 'Default (recommended)',
					description: 'Opus 5.5',
				},
				{
					id: 'opus',
					resolved: 'claude-opus-5-5',
					name: 'Opus 5.5',
					description: 'For complex work',
				},
				{
					id: 'claude-fable-5-1',
					resolved: 'claude-fable-5-1',
					name: 'Fable 5.1',
					description: 'For your toughest challenges',
				},
				{
					id: 'sonnet',
					resolved: 'claude-sonnet-5-5',
					name: 'Sonnet 5.5',
					description: 'Most efficient',
				},
			],
		});
		const button = page.getByRole('button', { name: /^Model:/ });

		await button.waitFor({ timeout: 5000 });
		await button.click();
		expect(await page.getByRole('menuitemradio').count()).toBe(4);
		await page.getByRole('menuitemradio', { name: /Fable 5\.1/ }).waitFor({ timeout: 5000 });
		expect(
			await page.getByRole('menuitemradio', { name: /^Opus 5\.5/ }).getAttribute('aria-checked'),
		).toBe('true');

		// The model it already runs on: the menu closes, nothing is sent.
		await page.getByRole('menuitemradio', { name: /^Opus 5\.5/ }).click();
		await page.getByRole('menu').waitFor({ state: 'detached', timeout: 5000 });
		await Bun.sleep(150);
		expect(
			received
				.slice(before)
				.some(
					(entry) => entry.message.type === 'action' && entry.message.action.type === 'set_model',
				),
		).toBe(false);

		await button.click();
		await page.getByRole('menuitemradio', { name: /Sonnet 5\.5/ }).click();
		await waitUntil(() =>
			received
				.slice(before)
				.some(
					(entry) =>
						entry.message.type === 'action' &&
						entry.message.action.type === 'set_model' &&
						entry.message.action.model === 'sonnet',
				),
		);
		// Not before the session says it switched; then the alias is said as the model it runs on.
		expect(await chip.textContent()).toBe('Opus 5.5 · 1M');
		store.dispatch({ type: 'context_usage', ref: REF, used: 1000, max: 200_000 });
		store.dispatch({ type: 'session_model', ref: REF, model: 'sonnet' });
		await page.waitForFunction(
			() => document.querySelector('.model-chip')?.textContent === 'Sonnet 5.5',
			undefined,
			{ timeout: 5000 },
		);
		store.dispatch({ type: 'conversation_reset', ref: REF });
		await context.close();
	}, 20_000);

	it('working: thinking at the foot of the stream; a running tool shows it on its own line, never twice; gone once the turn ends', async () => {
		await ensureIdle(REF);
		const { context, page } = await openWithCommands();
		const line = page.locator('.line.working');

		store.dispatch({ type: 'turn_started', ref: REF });
		await line.getByText('Thinking').waitFor({ timeout: 5000 });
		expect(await page.locator(`.vo-tab[data-ref="${REF}"] .dot.running`).count()).toBe(1);

		store.dispatch({
			type: 'tool',
			ref: REF,
			name: 'Bash',
			summary: 'run pnpm test --filter checkout',
		});
		const running = page.locator('.line.tool.running');
		await running.waitFor({ timeout: 5000 });
		expect(await running.textContent()).toContain('run pnpm test --filter checkout');
		expect(await running.locator('.working-dots').count()).toBe(1);
		expect(await line.count()).toBe(0);

		store.dispatch({ type: 'tool_result', ref: REF, ok: true, summary: '' });
		await line.getByText('Thinking').waitFor({ timeout: 5000 });
		expect(await running.count()).toBe(0);

		store.dispatch({ type: 'turn_ended', ref: REF, costUsd: 0, text: '' });
		await line.waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	}, 20_000);

	it("the context meter: how full the session is, right of the box; Compact goes through Voice OS's confirm", async () => {
		store.dispatch({ type: 'conversation_reset', ref: REF });
		const { context, page } = await openWithCommands();

		await fieldOf(page).waitFor({ timeout: 5000 });
		expect(await page.locator('.ctx-meter').count()).toBe(0);

		store.dispatch({ type: 'context_usage', ref: REF, used: 170_000, max: 200_000 });
		const meter = page.locator('.ctx-meter');

		await meter.waitFor({ timeout: 5000 });
		expect(await meter.textContent()).toBe('170k / 200k');
		expect(await meter.getAttribute('class')).toContain('high');

		await meter.click();
		await page.getByRole('menuitem', { name: /Compact/ }).click();
		await waitUntil(() =>
			store.state.asks.some(
				(ask) => ask.ref === REF && ask.kind === 'command' && ask.command === 'compact',
			),
		);
		expect(await page.getByRole('menu').count()).toBe(0);
		await page
			.locator('section[aria-label="confirm"]')
			.getByText('Compact the conversation?')
			.waitFor({ timeout: 5000 });

		const dismiss = () => {
			const held = store.state.asks.find((ask) => ask.ref === REF && ask.kind === 'command');

			store.dispatch({ type: 'answer_command', askId: held?.id ?? '', isApproved: false });
		};

		dismiss();
		await meter.click();
		await page.getByRole('menuitem', { name: /Clear/ }).click();
		await waitUntil(() =>
			store.state.asks.some(
				(ask) => ask.ref === REF && ask.kind === 'command' && ask.command === 'clear',
			),
		);
		dismiss();
		// The shared store: later tests start with no reading.
		store.dispatch({ type: 'conversation_reset', ref: REF });
		await context.close();
	}, 20_000);

	it('at phone width the mode chip and the box share one row; the meter and the model chip are left out', async () => {
		const { context, page } = await openWithCommands();

		await page.setViewportSize({ width: 390, height: 800 });
		// The context meter is left out at this width, like the route chip.
		store.dispatch({ type: 'context_usage', ref: REF, used: 41_600, max: 200_000 });
		await page.locator('.ctx-wrap').waitFor({ state: 'attached', timeout: 5000 });
		expect(await page.locator('.ctx-wrap').isVisible()).toBe(false);
		store.dispatch({ type: 'conversation_reset', ref: REF });
		// So is the model chip: the permission mode is the one that stays.
		store.dispatch({ type: 'session_model', ref: REF, model: 'claude-opus-5-5[1m]' });
		await page.locator('.model-wrap').waitFor({ state: 'attached', timeout: 5000 });
		expect(await page.locator('.model-wrap').isVisible()).toBe(false);
		const chip = await page.locator('.perm-chip:not(.model-chip)').boundingBox();
		const field = await fieldOf(page).boundingBox();

		expect(chip && field).toBeTruthy();
		// Side by side: the chip ends before the box starts, and their middles line up.
		expect((chip?.x ?? 0) + (chip?.width ?? 0)).toBeLessThanOrEqual(field?.x ?? 0);
		expect(
			Math.abs(
				(chip?.y ?? 0) + (chip?.height ?? 0) / 2 - ((field?.y ?? 0) + (field?.height ?? 0) / 2),
			),
		).toBeLessThan(12);
		await context.close();
	}, 20_000);

	it('"/update" typed whole runs update, even with a skill named update-config listed first', async () => {
		await ensureIdle(REF);
		store.dispatch({
			type: 'commands_listed',
			ref: REF,
			commands: [{ name: 'update-config', description: 'Configure', argumentHint: '' }],
		});
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: REF } });
		const { context, page } = await signIn();
		const calls = crew.calls.length;

		await fieldOf(page).fill('/update');
		await fieldOf(page).press('Enter');
		await waitUntil(() => crew.calls.slice(calls).some((call) => call.command.type === 'update'));
		expect(await fieldOf(page).inputValue()).toBe('');
		await context.close();
	}, 20_000);

	it('390 wide: the menu fits the screen', async () => {
		const { context, page } = await openWithCommands();

		await page.setViewportSize({ width: 390, height: 844 });
		await fieldOf(page).fill('/');
		await page.getByRole('listbox', { name: 'Commands' }).waitFor({ timeout: 5000 });
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
		await context.close();
	}, 20_000);
});

describe('phone', () => {
	const REF = 'store-front/main';
	const fromClient = (client: string, type: string) =>
		received.filter((entry) => entry.client === client && entry.message.type === type);

	// A phone as it signs in: its own link (/phone/<key>), so the key's cookie, the page's injected head
	// and the socket are what the test runs on. getUserMedia is counted. The install guide is waved
	// away, and the Esc that names the page's client goes up a level, so the screen is put back after.
	const openPhone = async (view: View = { kind: 'active' }): Promise<MicTab> => {
		const context = await browser.newContext({
			permissions: ['microphone'],
			viewport: { width: 390, height: 844 },
			hasTouch: true,
		});
		await context.addInitScript(() => {
			const probe = window as unknown as { __gum: number; __streams: MediaStream[] };
			const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
			probe.__gum = 0;
			probe.__streams = [];

			navigator.mediaDevices.getUserMedia = async (constraints) => {
				probe.__gum++;
				const stream = await getUserMedia(constraints);
				probe.__streams.push(stream);

				return stream;
			};
		});
		const page = await context.newPage();
		watchErrors(page);
		const response = await page.goto(`http://localhost:${gateway.port}/phone/${PHONE_KEY}`);
		expect(response?.status()).toBe(200);
		expect(new URL(page.url()).pathname).toBe(`/phone/${PHONE_KEY}`);
		await page.getByRole('button', { name: 'Use it in the browser instead' }).click();
		await page.waitForSelector('.vo.phone .mtop');
		const before = received.length;
		await page.keyboard.press('Escape');
		// The page's client id is whatever sent its first message.
		await waitUntil(() => received.length > before);
		const client = received.at(-1)?.client ?? '';
		store.dispatch({ type: 'switch_view', view });

		return { context, page, client };
	};

	// A screen above Home holds one history entry once it has rendered; a back before that would
	// leave the page, which no phone does.
	const waitForHeldEntry = (page: Page) =>
		page.waitForFunction(
			() => (history.state as { voiceosPhone?: boolean } | null)?.voiceosPhone === true,
		);

	const countGetUserMedia = (page: Page) =>
		page.evaluate(() => (window as unknown as { __gum: number }).__gum);

	const chooseOnPhone = async (page: Page, name: RegExp) => {
		await page.getByRole('button', { name: 'Listening mode' }).click();
		await page.getByRole('menuitemradio', { name }).click();
	};

	const onSession: View = { kind: 'session', ref: REF };

	const isNotWider = (page: Page) =>
		page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

	it('opens as a phone: the phone top bar and bar, no tab strip, nothing wider than the screen', async () => {
		const { context, page } = await openPhone();

		await page.locator('.mtop.home').waitFor({ timeout: 5000 });
		expect(await page.locator('.vo-top').count()).toBe(0);
		expect(await page.locator('.phone-bar').count()).toBe(1);
		expect(await isNotWider(page)).toBe(true);
		await context.close();
	}, 20_000);

	it('hands-free on a phone: the mic sends nothing while Voice OS speaks, and again once it is quiet', async () => {
		await ensureIdle(REF);
		const { context, page, client } = await openPhone(onSession);
		const chunksFrom = () => audioClients.filter((from) => from === client).length;

		await chooseOnPhone(page, /Hands-free/);
		await waitUntil(() => fromClient(client, 'listen_start').length === 1);
		await waitUntil(() => chunksFrom() > 3);

		// 1.5 s of speech at the speech rate (a quiet tone, so it really plays).
		const samples = new Int16Array(36_000).map((_, index) => Math.round(Math.sin(index / 8) * 800));
		const base64 = Buffer.from(samples.buffer).toString('base64');
		gateway.broadcast({ type: 'audio', id: 'ui-echo-clip', base64, isLast: false });
		gateway.broadcast({ type: 'audio', id: 'ui-echo-clip', base64: '', isLast: true });
		await Bun.sleep(300);
		const during = chunksFrom();
		await Bun.sleep(900);
		expect(chunksFrom()).toBe(during);

		// Over, and past its echo: the mic sends again.
		await Bun.sleep(1200);
		await waitUntil(() => chunksFrom() > during + 2);
		await chooseOnPhone(page, /Push to talk/);
		await context.close();
	}, 30_000);

	it('edge to edge: the page colour reaches the bottom of the screen, under the bar, on html and body too', async () => {
		await ensureIdle(REF);
		const { context, page } = await openPhone(onSession);
		await page.locator('.phone-bar').waitFor({ timeout: 5000 });

		const edges = await page.evaluate(() => {
			const box = (selector: string) =>
				(document.querySelector(selector) as HTMLElement).getBoundingClientRect();

			return {
				height: window.innerHeight,
				page: Math.round(box('.vo.phone').bottom),
				bar: Math.round(box('.phone-bar').bottom),
				html: getComputedStyle(document.documentElement).backgroundColor,
				body: getComputedStyle(document.body).backgroundColor,
			};
		});
		expect(edges).toEqual({
			height: 844,
			page: 844,
			bar: 844,
			html: 'rgb(11, 13, 16)',
			body: 'rgb(11, 13, 16)',
		});
		// The last rows of pixels are the page's colour, not black.
		const shot = await page.screenshot({ clip: { x: 0, y: 840, width: 390, height: 4 } });
		const { width, height, data } = await page.evaluate(async (base64) => {
			const image = new Image();
			image.src = `data:image/png;base64,${base64}`;
			await image.decode();
			const canvas = document.createElement('canvas');
			canvas.width = image.width;
			canvas.height = image.height;
			const drawing = canvas.getContext('2d') as CanvasRenderingContext2D;
			drawing.drawImage(image, 0, 0);

			return {
				width: image.width,
				height: image.height,
				data: [...drawing.getImageData(0, image.height - 1, 1, 1).data],
			};
		}, shot.toString('base64'));
		expect(width).toBeGreaterThan(0);
		expect(height).toBeGreaterThan(0);
		expect(data.slice(0, 3)).toEqual([11, 13, 16]);
		await context.close();
	}, 20_000);

	it('Home: a group made on the desktop is its own section first, in its colour; a tap on its row opens that session', async () => {
		await ensureIdle(REF);
		store.dispatch({ type: 'activate', ref: 'checkout-api/main' });

		for (const group of store.state.groups) {
			store.dispatch({ type: 'ungroup', id: group.id });
		}

		store.dispatch({
			type: 'create_group',
			refs: ['checkout-api/main', REF],
			name: 'Work',
			color: 'violet',
		});
		expect(store.state.groups).toHaveLength(1);
		const { context, page } = await openPhone();

		try {
			const section = page.locator('.ph-section[data-color="violet"]');
			await section.waitFor({ timeout: 5000 });
			expect(await section.locator('.ph-cap').innerText()).toBe('Work');
			expect(
				await page
					.locator('.ph-section')
					.first()
					.evaluate((element) => element.getAttribute('aria-label')),
			).toBe('Work');
			expect(await page.locator(`.ph-row[data-ref="${REF}"]`).count()).toBe(1);
			expect(await isNotWider(page)).toBe(true);
			await section.locator(`.ph-row[data-ref="${REF}"]`).click();
			await waitUntil(() => store.state.view.kind === 'session' && store.state.view.ref === REF);
		} finally {
			for (const group of store.state.groups) {
				store.dispatch({ type: 'ungroup', id: group.id });
			}

			store.dispatch({ type: 'switch_view', view: { kind: 'active' } });
			await context.close();
		}
	}, 20_000);

	it('Home is one list row per session, never the desktop rows; a tap opens the session, back returns', async () => {
		await ensureIdle(REF);
		const { context, page } = await openPhone();
		const row = page.locator(`.ph-row[data-ref="${REF}"]`);

		await row.waitFor({ timeout: 5000 });
		expect(await page.locator('.ws-home-row').count()).toBe(0);
		expect(await row.locator('.ph-line').innerText()).toBe('Ready');
		expect(await isNotWider(page)).toBe(true);
		await row.click();
		await waitUntil(() => store.state.view.kind === 'session' && store.state.view.ref === REF);
		await page.getByRole('button', { name: 'More' }).waitFor({ timeout: 5000 });

		// The top bar's back goes up a level and gives the history entry back, so the phone's own back
		// from Home leaves the app.
		await page.getByRole('button', { name: 'Back', exact: true }).click();
		await waitUntil(() => store.state.view.kind === 'active');
		await page.waitForFunction(
			() => !(history.state as { voiceosPhone?: boolean } | null)?.voiceosPhone,
		);

		// Opened again, the browser's back still returns Home.
		await row.click();
		await page.getByRole('button', { name: 'More' }).waitFor({ timeout: 5000 });
		await waitForHeldEntry(page);
		await page.goBack();
		await waitUntil(() => store.state.view.kind === 'active');
		expect(new URL(page.url()).pathname).toBe(`/phone/${PHONE_KEY}`);
		await context.close();
	}, 20_000);

	it('a tap moves the screen before the server answers; one it never answers goes back', async () => {
		await ensureIdle(REF);
		const { context, page } = await openPhone();
		const row = page.locator(`.ph-row[data-ref="${REF}"]`);
		await row.waitFor({ timeout: 5000 });
		heldActions = [];

		try {
			await row.click();
			await page.getByRole('button', { name: 'More' }).waitFor({ timeout: 1000 });
			expect(store.state.view.kind).toBe('active');
			// Opened from Home, before any answer: back returns to Home, never the machine's page.
			await page.getByRole('button', { name: 'Back', exact: true }).click();
			await page.locator('.ph-list').first().waitFor({ timeout: 1000 });
			expect(heldActions?.at(-1)).toEqual({ type: 'switch_view', view: { kind: 'active' } });
			await row.click();
			await page.getByRole('button', { name: 'More' }).waitFor({ timeout: 1000 });
			// Never answered: after a few seconds the page shows the server's screen again.
			await page.locator(`.ph-row[data-ref="${REF}"]`).waitFor({ timeout: 6000 });
		} finally {
			heldActions = null;
			await context.close();
		}
	}, 20_000);

	it('the server answered, then went back to Home at once: the phone follows the server', async () => {
		await ensureIdle(REF);
		const { context, page } = await openPhone();
		const row = page.locator(`.ph-row[data-ref="${REF}"]`);

		await row.click();
		await waitUntil(() => store.state.view.kind === 'session');
		await page.getByRole('button', { name: 'More' }).waitFor({ timeout: 5000 });
		store.dispatch({ type: 'switch_view', view: { kind: 'active' } });
		// Well under the pending time: an old move must not hold the session on screen.
		await row.waitFor({ timeout: 1000 });
		await context.close();
	}, 20_000);

	it("Back, then a session opened at once: the browser's back still returns Home, never leaves the app", async () => {
		await ensureIdle(REF);
		const { context, page } = await openPhone();
		const row = page.locator(`.ph-row[data-ref="${REF}"]`);

		await row.click();
		await page.getByRole('button', { name: 'More' }).waitFor({ timeout: 5000 });
		await page.getByRole('button', { name: 'Back', exact: true }).click();
		await row.click();
		await page.getByRole('button', { name: 'More' }).waitFor({ timeout: 5000 });
		await waitForHeldEntry(page);

		await page.goBack();
		await waitUntil(() => store.state.view.kind === 'active');
		expect(new URL(page.url()).pathname).toBe(`/phone/${PHONE_KEY}`);
		await context.close();
	}, 20_000);

	it("the phone's back gesture (the browser's back) closes ⋯ first, then leaves the session", async () => {
		await ensureIdle(REF);
		const { context, page } = await openPhone();

		await page.locator(`.ph-row[data-ref="${REF}"]`).click();
		await waitUntil(() => store.state.view.kind === 'session');
		await page.getByRole('button', { name: 'More' }).click();
		await page.locator('.mpanel').waitFor({ timeout: 5000 });
		await waitForHeldEntry(page);

		await page.goBack();
		await page.locator('.mpanel').waitFor({ state: 'detached', timeout: 5000 });
		expect(store.state.view.kind).toBe('session');
		expect(new URL(page.url()).pathname).toBe(`/phone/${PHONE_KEY}`);

		// ⋯ closed: the session holds its own entry again.
		await waitForHeldEntry(page);
		await page.goBack();
		await waitUntil(() => store.state.view.kind === 'active');
		expect(new URL(page.url()).pathname).toBe(`/phone/${PHONE_KEY}`);
		await context.close();
	}, 20_000);

	// A finger dragged across the screen, from fromX to toX, as touch events on the page; it ends with
	// touchend, touchcancel when the system takes the gesture, or 'none' with the finger still down.
	// 20 px each stepMs: 30 ms is a flick.
	const drag = (page: Page, fromX: number, toX: number, end = 'touchend', stepMs = 30) =>
		page.evaluate(
			async ({ startX, endX, endType, step }) => {
				const root = document.querySelector('.vo.phone') as HTMLElement;
				const touchAt = (x: number) =>
					new Touch({ identifier: 1, target: root, clientX: x, clientY: 400 });
				const fire = (type: string, x: number) =>
					root.dispatchEvent(
						new TouchEvent(type, {
							bubbles: true,
							cancelable: true,
							touches: type === endType ? [] : [touchAt(x)],
							changedTouches: [touchAt(x)],
						}),
					);
				fire('touchstart', startX);

				for (let x = startX + 10; x <= endX; x += 20) {
					fire('touchmove', x);
					await new Promise((resolve) => setTimeout(resolve, step));
				}

				if (endType !== 'none') {
					fire(endType, endX);
				}
			},
			{ startX: fromX, endX: toX, endType: end, step: stepMs },
		);

	// Finishes a drag(…, 'none'): the finger leaves the screen where it stopped.
	const lift = (page: Page, x: number) =>
		page.evaluate((endX) => {
			const root = document.querySelector('.vo.phone') as HTMLElement;
			const touch = new Touch({ identifier: 1, target: root, clientX: endX, clientY: 400 });
			root.dispatchEvent(
				new TouchEvent('touchend', { bubbles: true, cancelable: true, changedTouches: [touch] }),
			);
		}, x);

	// The installed app: the swipe is only ours there. Read as the swipe is armed, so the screen is
	// rendered again after the flag is set.
	const markInstalled = async (page: Page, view: View) => {
		await page.evaluate(() =>
			Object.defineProperty(navigator, 'standalone', { value: true, configurable: true }),
		);
		store.dispatch({ type: 'switch_view', view: { kind: 'active' } });
		store.dispatch({ type: 'switch_view', view });
		await page.getByRole('button', { name: 'More' }).waitFor({ timeout: 5000 });
		await Bun.sleep(200);
	};

	const readScreenShift = (page: Page) =>
		page.locator('.ph-screen').evaluate((node) => (node as HTMLElement).style.transform);

	const fromHome: View = { kind: 'session', ref: REF, from: 'active' };

	it('installed: a drag from the left edge goes back; a short one springs the screen home', async () => {
		await ensureIdle(REF);
		const { context, page } = await openPhone(fromHome);
		await markInstalled(page, fromHome);

		// Short and slow: not past a third, not a flick.
		await drag(page, 6, 76, 'touchend', 120);
		await Bun.sleep(400);
		expect(store.state.view.kind).toBe('session');
		await page.locator('.ph-under').waitFor({ state: 'hidden', timeout: 2000 });
		// Still drawn, only hidden: ready for the next swipe without a render.
		expect(await page.locator('.ph-under').count()).toBe(1);
		expect(await readScreenShift(page)).toBe('');

		await drag(page, 6, 236);
		await waitUntil(() => store.state.view.kind === 'active');
		// Home was already uncovered by the swipe: it does not slide in a second time.
		await page.locator('.ph-list').first().waitFor({ timeout: 5000 });
		expect(await page.locator('.ph-screen.pop').count()).toBe(0);
		// Only that change skipped its slide: the next screen slides in as usual.
		await page.locator(`.ph-row[data-ref="${REF}"]`).click();
		await page.getByRole('button', { name: 'More' }).waitFor({ timeout: 5000 });
		expect(await page.locator('.ph-screen.push').count()).toBe(1);
		await context.close();
	}, 20_000);

	it('installed: mid-swipe, Home shows underneath; once back, nothing is left under the screen', async () => {
		await ensureIdle(REF);
		const { context, page } = await openPhone(fromHome);
		await markInstalled(page, fromHome);

		// Home underneath is drawn before the finger lands, hidden: the drag renders nothing new.
		await page.locator(`.ph-under .ph-row[data-ref="${REF}"]`).waitFor({ state: 'attached' });
		expect(await page.locator('.ph-under').isVisible()).toBe(false);

		// Held at 150 px: the finger is still down.
		await drag(page, 6, 156, 'none', 60);
		await page.locator(`.ph-under .ph-row[data-ref="${REF}"]`).waitFor({ timeout: 5000 });
		// Written once a frame, from where the finger stopped (150 px in), not an earlier move.
		await page.waitForFunction(
			() =>
				(document.querySelector('.ph-screen') as HTMLElement).style.transform ===
				'translateX(150px)',
		);
		// Home underneath follows the finger: part-way in, part-way out from under its dark layer.
		const under = await page.evaluate(() => {
			const layer = document.querySelector('.ph-under') as HTMLElement;
			const dim = document.querySelector('.ph-under-dim') as HTMLElement;

			return {
				shift: Number.parseFloat(
					/translateX\((-?[\d.]+)%\)/.exec(layer.style.transform)?.[1] ?? 'NaN',
				),
				dim: Number.parseFloat(dim.style.opacity),
				filter: getComputedStyle(layer).filter,
			};
		});
		const progress = 150 / 390;
		expect(under.shift).toBeCloseTo(-24 * (1 - progress), 1);
		expect(under.dim).toBeCloseTo(0.4 * (1 - progress), 2);
		// No filter on the layer: it would be redrawn on every frame of the drag.
		expect(under.filter).toBe('none');
		// The dark layer covers all of Home underneath, its top bar too.
		const layers = await page.evaluate(() => ({
			dim: Number(getComputedStyle(document.querySelector('.ph-under-dim') as Element).zIndex),
			bar: Number(getComputedStyle(document.querySelector('.ph-under .mtop') as Element).zIndex),
		}));
		expect(layers.dim).toBeGreaterThan(layers.bar);
		// The bar stays on top of what is uncovered.
		const isBarOnTop = await page.evaluate(() => {
			const bar = (document.querySelector('.phone-bar') as HTMLElement).getBoundingClientRect();
			const hit = document.elementFromPoint(bar.left + bar.width / 2, bar.top + bar.height / 2);

			return Boolean(hit?.closest('.phone-bar'));
		});
		expect(isBarOnTop).toBe(true);

		await lift(page, 156);
		await waitUntil(() => store.state.view.kind === 'active');
		await page.locator('.ph-under').waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	}, 20_000);

	it('installed: a swipe back to a machine page draws nothing underneath', async () => {
		await ensureIdle(REF);
		// Not active: opened, the session sits under its machine's page, not Home.
		store.dispatch({ type: 'deactivate', ref: REF });
		const fromMachine: View = { kind: 'session', ref: REF };
		const { context, page } = await openPhone(fromMachine);

		try {
			await markInstalled(page, fromMachine);
			await drag(page, 6, 156, 'none', 60);
			await page.locator('.vo.phone.swiping').waitFor({ timeout: 5000 });
			expect(await page.locator('.ph-under').count()).toBe(0);
		} finally {
			store.dispatch({ type: 'activate', ref: REF });
			await context.close();
		}
	}, 20_000);

	it('installed, ⋯ open: a swipe draws nothing underneath, closes ⋯ and the session stays', async () => {
		await ensureIdle(REF);
		const { context, page } = await openPhone(fromHome);
		await markInstalled(page, fromHome);
		await page.getByRole('button', { name: 'More' }).click();
		await page.locator('.mpanel').waitFor({ timeout: 5000 });

		await drag(page, 6, 156, 'none', 60);
		await page.locator('.vo.phone.swiping').waitFor({ timeout: 5000 });
		expect(await page.locator('.ph-under').count()).toBe(0);

		await lift(page, 156);
		await page.locator('.mpanel').waitFor({ state: 'detached', timeout: 5000 });
		expect(store.state.view.kind).toBe('session');
		await page.waitForFunction(
			() => (document.querySelector('.ph-screen') as HTMLElement).style.transform === '',
		);
		await context.close();
	}, 20_000);

	it('installed: the view changes under a held swipe; nothing is left underneath when a session opens again', async () => {
		await ensureIdle(REF);
		const { context, page } = await openPhone(fromHome);
		await markInstalled(page, fromHome);

		await drag(page, 6, 156, 'none', 60);
		await page.locator('.ph-under').waitFor({ state: 'visible', timeout: 5000 });
		store.dispatch({ type: 'switch_view', view: { kind: 'active' } });
		await page.locator('.ph-list').first().waitFor({ timeout: 5000 });
		store.dispatch({ type: 'switch_view', view: fromHome });
		await page.getByRole('button', { name: 'More' }).waitFor({ timeout: 5000 });

		expect(await page.locator('.ph-under').isVisible()).toBe(false);
		expect(await page.locator('.vo.phone.swiping').count()).toBe(0);
		expect(await readScreenShift(page)).toBe('');
		await context.close();
	}, 20_000);

	it('installed: a swipe the system cancels springs home and never goes back', async () => {
		await ensureIdle(REF);
		const { context, page } = await openPhone(fromHome);
		await markInstalled(page, fromHome);

		await drag(page, 6, 236, 'touchcancel');
		await Bun.sleep(500);
		expect(store.state.view.kind).toBe('session');
		await page.locator('.ph-under').waitFor({ state: 'hidden', timeout: 2000 });
		expect(await readScreenShift(page)).toBe('');
		await context.close();
	}, 20_000);

	it('installed: a drag that starts inside the screen is not a back swipe', async () => {
		await ensureIdle(REF);
		const { context, page } = await openPhone(fromHome);
		await markInstalled(page, fromHome);

		await drag(page, 100, 336);
		await Bun.sleep(400);
		expect(store.state.view.kind).toBe('session');
		await context.close();
	}, 20_000);

	it("in a browser tab the edge drag is the browser's, not ours", async () => {
		await ensureIdle(REF);
		const { context, page } = await openPhone(fromHome);
		await page.getByRole('button', { name: 'More' }).waitFor({ timeout: 5000 });

		await drag(page, 6, 236);
		await Bun.sleep(500);
		expect(store.state.view.kind).toBe('session');
		await context.close();
	}, 20_000);

	it('installed, ⋯ open: an edge drag closes ⋯ and leaves the screen in place', async () => {
		await ensureIdle(REF);
		const { context, page } = await openPhone(fromHome);
		await markInstalled(page, fromHome);
		await page.getByRole('button', { name: 'More' }).click();
		await page.locator('.mpanel').waitFor({ timeout: 5000 });

		await drag(page, 6, 236);
		await page.locator('.mpanel').waitFor({ state: 'detached', timeout: 5000 });
		expect(store.state.view.kind).toBe('session');
		expect(await readScreenShift(page)).toBe('');
		await context.close();
	}, 20_000);

	it('Settings on a phone: one scroll of groups, no section menu, nothing sideways; a mode row picks the mode', async () => {
		const { context, page } = await openPhone({ kind: 'settings' });
		await page.getByRole('region', { name: 'Voice OS settings' }).waitFor({ timeout: 5000 });

		expect(await page.getByRole('navigation', { name: 'Settings sections' }).isVisible()).toBe(
			false,
		);
		expect(await isNotWider(page)).toBe(true);
		// A phone has no "voice" in its top bar: the row says what it does instead.
		const settings = page.getByRole('region', { name: 'Voice OS settings' });
		expect(await settings.innerText()).toContain('Voice OS listens and speaks.');
		expect(await settings.innerText()).not.toContain('click “voice”');
		const dictation = page.locator('.vs-mode', { hasText: 'Dictation' });
		expect(await dictation.innerText()).toContain('Send when you are done.');
		await dictation.click();
		await page
			.locator('.vs-mode[aria-pressed="true"]', { hasText: 'Dictation' })
			.waitFor({ timeout: 5000 });
		await chooseOnPhone(page, /Push to talk/);
		await context.close();
	}, 20_000);

	it("a long path, a wide table and a long code line: the history stays the screen's width; table and code scroll on their own", async () => {
		await ensureIdle(REF);
		store.dispatch({
			type: 'assistant_text',
			ref: REF,
			text: [
				'The file is /Users/dev/.crew/workspaces/store/main/store-front/src/catalog/components/SearchBoxWithAutocompleteAndKeyboardNavigation.tsx',
				'',
				'| column | type | default | description |',
				'|---|---|---|---|',
				'| product_variant_identifier | varchar(255) | null | the variant this row belongs to, joined on product_variants.id |',
				'',
				'```ts',
				'export const filterProductsByQueryAndCategoryAndPriceRange = (products: Product[], query: string, category: string) => products.filter((product) => product.name.includes(query));',
				'```',
			].join('\n'),
		});
		const { context, page } = await openPhone(onSession);
		await page.locator('.vo-stream table').waitFor({ timeout: 5000 });

		const widths = await page.evaluate(() => {
			const stream = document.querySelector('.vo-stream') as HTMLElement;
			const scrolls = (selector: string) => {
				const node = stream.querySelector(selector) as HTMLElement;

				return node.scrollWidth > node.clientWidth && getComputedStyle(node).overflowX === 'auto';
			};

			// A cell breaks only between words: "default" stays one line, never "def / aul / t".
			const header = [...stream.querySelectorAll('th')].find(
				(cell) => cell.textContent === 'default',
			);
			const range = document.createRange();
			range.selectNodeContents(header as Node);

			return {
				isStreamInside: stream.scrollWidth <= stream.clientWidth,
				isTableScrolling: scrolls('table'),
				isCodeScrolling: scrolls('pre'),
				headerLines: range.getClientRects().length,
			};
		});
		expect(widths).toEqual({
			isStreamInside: true,
			isTableScrolling: true,
			isCodeScrolling: true,
			headerLines: 1,
		});
		expect(await isNotWider(page)).toBe(true);
		await context.close();
	}, 20_000);

	it('queued messages on a phone: "N queued" above the bar; its sheet sends one now or cancels it', async () => {
		await ensureIdle(REF);
		for (const text of ['run the tests', 'then deploy to staging', 'and post the link']) {
			store.dispatch({ type: 'send', ref: REF, text });
		}
		// The first may have started a turn of its own: the rest wait.
		const queue = () => store.state.sessions[REF]?.queue ?? [];
		await waitUntil(() => queue().length >= 2);
		const { context, page, client } = await openPhone(onSession);
		const sentOf = (type: string) =>
			fromClient(client, 'action')
				.map((entry) => (entry.message as { action: { type: string; queuedId?: string } }).action)
				.filter((action) => action.type === type);

		const row = page.locator('.ph-queue');
		await row.waitFor({ timeout: 5000 });
		expect(await row.getAttribute('aria-label')).toBe(
			`${queue().length} queued, sent after this turn`,
		);
		await row.click();
		const sheet = page.getByRole('region', { name: 'Queued messages' });
		await sheet.waitFor({ timeout: 5000 });
		expect(await isNotWider(page)).toBe(true);

		const deploy = queue().find((item) => item.text === 'then deploy to staging');
		await sheet
			.locator('li', { hasText: 'then deploy to staging' })
			.getByRole('button', { name: 'Cancel' })
			.click();
		await waitUntil(() => sentOf('cancel_queued').length === 1);
		expect(sentOf('cancel_queued')[0]?.queuedId).toBe(deploy?.id);
		await page
			.locator(`.ph-queue[aria-label="${queue().length} queued, sent after this turn"]`)
			.waitFor({ timeout: 5000 });

		const post = queue().find((item) => item.text === 'and post the link');
		await sheet
			.locator('li', { hasText: 'and post the link' })
			.getByRole('button', { name: 'Send now' })
			.click();
		await waitUntil(() => sentOf('promote_queued').length === 1);
		expect(sentOf('promote_queued')[0]?.queuedId).toBe(post?.id);

		// The last one gone: the row and the sheet go too, and the next queue starts folded.
		for (const item of queue()) {
			store.dispatch({ type: 'cancel_queued', ref: REF, queuedId: item.id });
		}
		await page.locator('.ph-queue').waitFor({ state: 'detached', timeout: 5000 });
		expect(await sheet.count()).toBe(0);
		if (store.state.sessions[REF]?.status !== 'running') {
			store.dispatch({ type: 'turn_started', ref: REF });
		}
		store.dispatch({ type: 'send', ref: REF, text: 'one more' });
		await row.waitFor({ timeout: 5000 });
		expect(await row.getAttribute('aria-expanded')).toBe('false');
		await context.close();

		// Nothing left to send behind the tests after this one.
		for (const item of queue()) {
			store.dispatch({ type: 'cancel_queued', ref: REF, queuedId: item.id });
		}
		await ensureIdle(REF);
	}, 20_000);

	it('a queue on a session with no turn running says only how many: nothing is "after this turn"', async () => {
		await ensureIdle(REF);
		store.dispatch({ type: 'deactivate', ref: REF });
		const { context, page } = await openPhone({ kind: 'session', ref: REF });

		try {
			// Words to an inactive session wait in its queue; nothing starts it.
			store.dispatch({ type: 'send', ref: REF, text: 'check the logs when you are back' });
			const row = page.locator('.ph-queue');
			await row.waitFor({ timeout: 5000 });
			expect(await row.getAttribute('aria-label')).toBe('1 queued');
			expect(await row.innerText()).not.toContain('after this turn');
		} finally {
			for (const item of store.state.sessions[REF]?.queue ?? []) {
				store.dispatch({ type: 'cancel_queued', ref: REF, queuedId: item.id });
			}
			store.dispatch({ type: 'activate', ref: REF });
			await context.close();
		}
	}, 20_000);

	it('the bar sits at the very bottom at rest, on every screen and after each change', async () => {
		await ensureIdle(REF);
		const { context, page } = await openPhone();
		const barBottom = () =>
			page
				.locator('.phone-bar')
				.evaluate((node) => Math.round(node.getBoundingClientRect().bottom));

		await page.locator(`.ph-row[data-ref="${REF}"]`).waitFor({ timeout: 5000 });
		expect(await barBottom()).toBe(844);
		await page.locator(`.ph-row[data-ref="${REF}"]`).click();
		await page.getByRole('button', { name: 'More' }).waitFor({ timeout: 5000 });
		await Bun.sleep(400);
		expect(await barBottom()).toBe(844);
		await page.getByRole('button', { name: 'Back', exact: true }).click();
		await page.locator('.ph-list').first().waitFor({ timeout: 5000 });
		await Bun.sleep(400);
		expect(await barBottom()).toBe(844);

		// Sizes left over from a keyboard (or an iOS height that came out short) never move the page
		// at rest: only the keyboard rule reads them.
		const box = await page.evaluate(() => {
			document.documentElement.toggleAttribute('data-keyboard', false);
			document.documentElement.style.setProperty('--vvh', '700px');
			document.documentElement.style.setProperty('--vvt', '40px');
			const rect = (document.querySelector('.vo.phone') as HTMLElement).getBoundingClientRect();

			return { top: Math.round(rect.top), bottom: Math.round(rect.bottom) };
		});
		expect(box).toEqual({ top: 0, bottom: 844 });
		expect(await barBottom()).toBe(844);
		await context.close();
	}, 20_000);

	it('with the keyboard up the page sits on what is visible: it starts where the visual viewport does', async () => {
		const { context, page } = await openPhone(onSession);
		await page.locator('.phone-bar').waitFor({ timeout: 5000 });

		// What usePhoneViewport sets when iOS pans the visual viewport down to show a field.
		const box = await page.evaluate(() => {
			document.documentElement.toggleAttribute('data-keyboard', true);
			document.documentElement.style.setProperty('--vvt', '120px');
			document.documentElement.style.setProperty('--vvh', '400px');
			const box = (document.querySelector('.vo.phone') as HTMLElement).getBoundingClientRect();

			return { top: Math.round(box.top), height: Math.round(box.height) };
		});
		expect(box).toEqual({ top: 120, height: 400 });

		// With the keyboard up the bar drops the room it keeps for the home indicator.
		const padding = () =>
			page.locator('.phone-bar').evaluate((node) => getComputedStyle(node).paddingBottom);
		await page.evaluate(() => document.documentElement.toggleAttribute('data-keyboard', false));
		expect(await padding()).toBe('12px');
		await page.evaluate(() => document.documentElement.toggleAttribute('data-keyboard', true));
		expect(await padding()).toBe('8px');
		await context.close();
	}, 20_000);

	it('the page follows the visible part only while it is much smaller (a keyboard), and gives it back after', async () => {
		const { context, page } = await openPhone(onSession);
		await page.locator('.phone-bar').waitFor({ timeout: 5000 });
		const readFit = () =>
			page.evaluate(() => ({
				isKeyboard: document.documentElement.hasAttribute('data-keyboard'),
				height: document.documentElement.style.getPropertyValue('--vvh'),
			}));

		// At rest the page is the full screen: nothing set.
		expect(await readFit()).toEqual({ isKeyboard: false, height: '' });

		// Zoomed in, the visual viewport is half the page, as a keyboard makes it.
		const cdp = await context.newCDPSession(page);
		await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 });
		await page.waitForFunction(() => document.documentElement.hasAttribute('data-keyboard'));
		const zoomed = await page.evaluate(() => ({
			height: document.documentElement.style.getPropertyValue('--vvh'),
			visible: `${Math.round(window.visualViewport?.height ?? 0)}px`,
		}));
		expect(zoomed.height).toBe(zoomed.visible);

		await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });
		await page.waitForFunction(() => !document.documentElement.hasAttribute('data-keyboard'));
		expect(await readFit()).toEqual({ isKeyboard: false, height: '' });
		await context.close();
	}, 20_000);

	it('push to talk on a phone: leaving the app lets go of the mic, coming back opens nothing, the next press opens it', async () => {
		await ensureIdle(REF);
		const { context, page, client } = await openPhone(onSession);
		const mic = page.getByRole('button', { name: 'Hold to talk' });
		await mic.waitFor({ timeout: 5000 });
		// Allowed already: the mic opens at load, for the first press's pre-roll.
		await page.waitForFunction(() => (window as unknown as { __gum: number }).__gum === 1);

		const setVisibility = (state: 'hidden' | 'visible') =>
			page.evaluate((value) => {
				Object.defineProperty(document, 'visibilityState', { value, configurable: true });
				document.dispatchEvent(new Event('visibilitychange'));
			}, state);
		const isHeld = () =>
			page.evaluate(() =>
				(window as unknown as { __streams: MediaStream[] }).__streams.some((stream) =>
					stream.getTracks().some((track) => track.readyState === 'live'),
				),
			);

		expect(await isHeld()).toBe(true);
		await setVisibility('hidden');
		await page.waitForFunction(
			() =>
				!(window as unknown as { __streams: MediaStream[] }).__streams.some((stream) =>
					stream.getTracks().some((track) => track.readyState === 'live'),
				),
		);
		await setVisibility('visible');
		await Bun.sleep(300);
		expect(await countGetUserMedia(page)).toBe(1);
		expect(await isHeld()).toBe(false);

		const box = await mic.boundingBox();
		await page.mouse.move((box?.x ?? 0) + 18, (box?.y ?? 0) + 18);
		await page.mouse.down();
		await waitUntil(() => fromClient(client, 'ptt_start').length === 1);
		expect(await countGetUserMedia(page)).toBe(2);
		await page.mouse.up();
		await waitUntil(() => fromClient(client, 'ptt_stop').length === 1);
		await context.close();
	}, 20_000);

	it('push to talk on a phone, left mid-press or right after: each press still ends with its ptt_stop', async () => {
		await ensureIdle(REF);
		const { context, page, client } = await openPhone(onSession);
		const mic = page.getByRole('button', { name: 'Hold to talk' });
		await mic.waitFor({ timeout: 5000 });
		const box = await mic.boundingBox();

		await page.mouse.move((box?.x ?? 0) + 18, (box?.y ?? 0) + 18);
		await page.mouse.down();
		await waitUntil(() => fromClient(client, 'ptt_start').length === 1);
		await page.evaluate(() => {
			Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
			document.dispatchEvent(new Event('visibilitychange'));
		});
		await waitUntil(() => fromClient(client, 'ptt_stop').length === 1);
		await Bun.sleep(300);
		expect(fromClient(client, 'ptt_stop')).toHaveLength(1);
		await page.mouse.up();

		// Let go, then left at once: the press's tail is still streaming, and still ends with its stop.
		await page.evaluate(() => {
			Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
			document.dispatchEvent(new Event('visibilitychange'));
		});
		await page.mouse.down();
		await waitUntil(() => fromClient(client, 'ptt_start').length === 2);
		await page.mouse.up();
		await page.evaluate(() => {
			Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
			document.dispatchEvent(new Event('visibilitychange'));
		});
		await waitUntil(() => fromClient(client, 'ptt_stop').length === 2);
		await context.close();
	}, 20_000);

	it('holding the mic sends ptt_start, letting go ptt_stop; the bar lights up while held', async () => {
		await ensureIdle(REF);
		const { context, page, client } = await openPhone(onSession);
		const mic = page.getByRole('button', { name: 'Hold to talk' });
		await mic.waitFor({ timeout: 5000 });
		const box = await mic.boundingBox();

		await page.mouse.move((box?.x ?? 0) + 18, (box?.y ?? 0) + 18);
		await page.mouse.down();
		await waitUntil(() => fromClient(client, 'ptt_start').length === 1);
		await page.locator('.mbar.hot').waitFor({ timeout: 5000 });
		await Bun.sleep(400);
		await page.mouse.up();
		await waitUntil(() => fromClient(client, 'ptt_stop').length === 1);
		await context.close();
	}, 20_000);

	it('text only: a message box that sends what is typed, and no audio at all', async () => {
		await ensureIdle(REF);
		const { context, page, client } = await openPhone(onSession);
		const chunks = audioChunks.length;

		await chooseOnPhone(page, /Text only/);
		const gumAfterChoosing = await countGetUserMedia(page);
		const box = page.getByRole('textbox', { name: 'Type a message' });
		await box.waitFor({ timeout: 5000 });
		expect(await box.getAttribute('placeholder')).toBe(`Message ${REF}`);
		await box.fill('run the catalog tests again');
		await page.getByRole('button', { name: 'Send', exact: true }).click();
		await waitUntil(() =>
			fromClient(client, 'utterance').some(
				(entry) => (entry.message as { text?: string }).text === 'run the catalog tests again',
			),
		);
		await page.keyboard.down('Space');
		await Bun.sleep(300);
		await page.keyboard.up('Space');
		await Bun.sleep(300);
		expect(fromClient(client, 'ptt_start')).toHaveLength(0);
		expect(audioChunks.length).toBe(chunks);
		// Nothing asks for the mic once Text only is chosen.
		expect(await countGetUserMedia(page)).toBe(gumAfterChoosing);
		await context.close();
	}, 20_000);

	it('text only from the first load opens no mic at all, and a server listen_off leaves it alone', async () => {
		await ensureIdle(REF);
		const { context, page } = await openPhone(onSession);

		await chooseOnPhone(page, /Text only/);
		await page.reload();
		await page.getByRole('textbox', { name: 'Type a message' }).waitFor({ timeout: 5000 });
		await Bun.sleep(500);
		expect(await countGetUserMedia(page)).toBe(0);

		// Another tab took listening: the server tells this one to go back to push to talk.
		gateway.broadcast({ type: 'listen_off', reason: 'another tab is listening' });
		await Bun.sleep(400);
		expect(await page.getByRole('textbox', { name: 'Type a message' }).isVisible()).toBe(true);
		expect(await page.getByRole('button', { name: 'Hold to talk' }).count()).toBe(0);
		expect(await countGetUserMedia(page)).toBe(0);
		await context.close();
	}, 20_000);

	it("a phone's link in the browser, keys missing: the install guide, never the keys sheet over it", async () => {
		store.dispatch({ type: 'setup', missing: ['/k/anthropic.key', '/k/soniox.key'] });
		const context = await browser.newContext({
			viewport: { width: 390, height: 844 },
			hasTouch: true,
			userAgent:
				'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
		});
		const page = await context.newPage();
		watchErrors(page);

		try {
			await page.goto(`http://localhost:${gateway.port}/phone/${PHONE_KEY}`);
			await page
				.getByRole('heading', { name: 'Put Voice OS on your home screen' })
				.waitFor({ timeout: 5000 });
			await Bun.sleep(300);
			expect(await page.getByRole('dialog', { name: 'Before you talk' }).count()).toBe(0);

			// Waved away: Voice OS in the browser, and the keys can ask now.
			await page.getByRole('button', { name: 'Use it in Safari instead' }).click();
			await page.getByRole('dialog', { name: 'Before you talk' }).waitFor({ timeout: 5000 });
		} finally {
			store.dispatch({ type: 'setup', missing: [] });
			await context.close();
		}
	}, 20_000);

	it('dictation: the mic starts it, Send ends it — ptt_start with dictation, then ptt_stop', async () => {
		await ensureIdle(REF);
		const { context, page, client } = await openPhone(onSession);

		await chooseOnPhone(page, /Dictation/);
		await page.getByRole('button', { name: 'Start dictating' }).click();
		await waitUntil(() => fromClient(client, 'ptt_start').length === 1);
		expect(fromClient(client, 'ptt_start')[0]?.message).toMatchObject({ dictation: true });
		await page.locator('.mbar.tall').waitFor({ timeout: 5000 });
		await Bun.sleep(400);
		await page.getByRole('button', { name: 'Send the dictation' }).click();
		await waitUntil(() => fromClient(client, 'ptt_stop').length === 1);
		await page.getByRole('button', { name: 'Start dictating' }).waitFor({ timeout: 5000 });
		await context.close();
	}, 20_000);

	it("⋯ opens the workstream's sidebar full screen: its tools and a new task; Done closes it, and the other tabs never move", async () => {
		await ensureIdle(REF);
		const { context, page } = await openPhone(onSession);

		await page.getByRole('button', { name: 'More' }).click();
		const more = page.getByRole('region', { name: 'Session details' });
		await more.waitFor({ timeout: 5000 });
		expect(await more.getByRole('region', { name: 'Tools' }).isVisible()).toBe(true);
		expect(await more.getByRole('button', { name: 'New task' }).isVisible()).toBe(true);
		expect(await more.getByRole('button', { name: 'Rename' }).isVisible()).toBe(true);
		expect(await more.getByRole('button', { name: 'Deactivate' }).isVisible()).toBe(true);
		expect(await isNotWider(page)).toBe(true);
		expect(store.state.view).toMatchObject({ kind: 'session', ref: REF });
		await more.getByRole('button', { name: 'Done' }).click();
		await more.waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	}, 20_000);

	it('a question is the last thing in the stream, the bar under it, nothing sideways', async () => {
		await ensureIdle(REF);
		const { context, page } = await openPhone(onSession);

		store.dispatch({
			type: 'ask_opened',
			ask: {
				id: 'ui-phone-question',
				ref: REF,
				at: 5,
				kind: 'question',
				input: {},
				questions: [
					{
						question: 'Where should the worker pick up the order emails from?',
						multiSelect: false,
						options: [{ label: 'A Redis queue' }, { label: 'A jobs table in Postgres' }],
					},
				],
			},
		});
		const card = page.locator('.vo-stream > section[aria-label="question"]');
		await card.waitFor({ timeout: 5000 });
		const isLast = await page.evaluate(() => {
			const stream = document.querySelector('.vo-stream');

			return stream?.lastElementChild?.getAttribute('aria-label') === 'question';
		});
		expect(isLast).toBe(true);
		expect(await page.locator('.phone-bar section[aria-label="question"]').count()).toBe(0);
		expect(await isNotWider(page)).toBe(true);
		store.dispatch({ type: 'ask_closed', askId: 'ui-phone-question' });
		await context.close();
	}, 20_000);

	it('one main screen: the page opened last takes it, the other steps aside; Use here moves it back', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'active' } });
		const first = await signIn();
		const overlayOf = (page: Page) =>
			page.getByRole('dialog', { name: 'Voice OS is open elsewhere' });

		await Bun.sleep(300);
		expect(await overlayOf(first.page).count()).toBe(0);

		const second = await signIn();
		await overlayOf(first.page).waitFor({ timeout: 5000 });
		expect(await overlayOf(first.page).innerText()).toContain('Voice OS is open on');
		expect(await overlayOf(second.page).count()).toBe(0);

		// Aside, the first neither talks nor listens: Space opens nothing.
		const starts = received.filter((entry) => entry.message.type === 'ptt_start').length;
		await first.page.keyboard.down('Space');
		await Bun.sleep(300);
		await first.page.keyboard.up('Space');
		await Bun.sleep(200);
		expect(received.filter((entry) => entry.message.type === 'ptt_start')).toHaveLength(starts);

		await first.page.getByRole('button', { name: 'Use here' }).click();
		await overlayOf(first.page).waitFor({ state: 'detached', timeout: 5000 });
		await overlayOf(second.page).waitFor({ timeout: 5000 });

		// The main screen is a tab, not a connection: closing it leaves the other aside until Use here.
		await first.context.close();
		await Bun.sleep(300);
		expect(await overlayOf(second.page).count()).toBe(1);
		await second.context.close();
	}, 30_000);

	it('the phone opened last is the main screen: its mic works; the Mac tab behind it steps aside', async () => {
		await ensureIdle(REF);
		const mac = await signIn();
		const { context, page, client } = await openPhone(onSession);

		await mac.page
			.getByRole('dialog', { name: 'Voice OS is open elsewhere' })
			.waitFor({ timeout: 5000 });
		const mic = page.getByRole('button', { name: 'Hold to talk' });
		await mic.waitFor({ timeout: 5000 });
		const box = await mic.boundingBox();
		await page.mouse.move((box?.x ?? 0) + 18, (box?.y ?? 0) + 18);
		await page.mouse.down();
		await waitUntil(() => fromClient(client, 'ptt_start').length === 1);
		await page.mouse.up();
		await waitUntil(() => fromClient(client, 'ptt_stop').length === 1);
		await context.close();
		await mac.context.close();
	}, 30_000);

	const overlayOn = (page: Page) =>
		page.getByRole('dialog', { name: 'Voice OS is open elsewhere' });

	// The page's client id: whatever its next message comes from (Esc sends one).
	const readClientId = async (page: Page): Promise<string> => {
		const before = received.length;
		await page.keyboard.press('Escape');
		await waitUntil(() => received.length > before);

		return received.at(-1)?.client ?? '';
	};

	it('a server restart: only the tab that was main claims it back; the other stays aside, no claim on its reconnect', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'active' } });
		const aside = await signIn();
		const main = await signIn();
		await overlayOn(aside.page).waitFor({ timeout: 5000 });

		const port = gateway.port;
		gateway.stop();
		gateway = startServer(port);

		// Both tabs come back (a restarted server reloads them). The former main takes it again; the
		// other never claims, so it is aside again, and the main one has no overlay.
		await main.page.locator('.vo-top').waitFor({ timeout: 15_000 });
		await Bun.sleep(1500);
		await overlayOn(aside.page).waitFor({ timeout: 10_000 });
		expect(await overlayOn(main.page).count()).toBe(0);
		// Counted, not inferred from the overlays: the aside tab's new connection never claimed.
		const asideId = await readClientId(aside.page);
		expect(claims.filter((client) => client === asideId)).toEqual([]);
		expect(await main.page.getByText('Voice is on no screen right now.').count()).toBe(0);
		await aside.context.close();
		await main.context.close();
	}, 40_000);

	it('a duplicated tab (its sessionStorage copied) is told tab_taken, takes its own id and stays aside', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'active' } });
		const original = await signIn();
		const readTabId = (page: Page) => page.evaluate(() => sessionStorage.getItem('voiceos-tab-id'));
		const copiedId = await readTabId(original.page);
		expect(copiedId).toBeTruthy();

		// "Duplicate tab": the copy loads with the original's sessionStorage. Copied once, so the
		// id the page makes for itself is what its later loads read.
		const context = await browser.newContext({ permissions: ['microphone'] });
		const page = await context.newPage();
		watchErrors(page);
		await page.goto(`http://localhost:${gateway.port}/login?token=${TOKEN}`);
		await context.addInitScript((id: string) => {
			if (!sessionStorage.getItem('ui-duplicated')) {
				sessionStorage.setItem('ui-duplicated', '1');
				sessionStorage.setItem('voiceos-tab-id', id);
				sessionStorage.setItem('voiceos-was-main', '1');
			}
		}, copiedId ?? '');
		await page.goto(`http://localhost:${gateway.port}/voice`);
		await page.waitForSelector('.vo-top');

		await page.waitForFunction((id) => sessionStorage.getItem('voiceos-tab-id') !== id, copiedId, {
			timeout: 5000,
		});
		await overlayOn(page).waitFor({ timeout: 5000 });
		expect(await overlayOn(original.page).count()).toBe(0);
		expect(await page.evaluate(() => sessionStorage.getItem('voiceos-was-main'))).toBeNull();

		// Its new id was said again: Use here works from it, and the original steps aside.
		await takeMainScreen(page);
		await overlayOn(original.page).waitFor({ timeout: 5000 });
		await original.context.close();
		await context.close();
	}, 30_000);

	it('a tab aside plays nothing and reports no audio_done; the main one does', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'active' } });
		const aside = await signIn();
		const asideId = await readClientId(aside.page);
		const main = await signIn();
		const mainId = await readClientId(main.page);
		await overlayOn(aside.page).waitFor({ timeout: 5000 });

		// 0.2 s of silence at the speech rate.
		const pcm = Buffer.alloc(9600).toString('base64');
		gateway.broadcast({ type: 'audio', id: 'ui-aside-clip', base64: pcm, isLast: false });
		gateway.broadcast({ type: 'audio', id: 'ui-aside-clip', base64: '', isLast: true });
		const doneFrom = (client: string) =>
			received.filter(
				(entry) =>
					entry.client === client &&
					entry.message.type === 'audio_done' &&
					entry.message.id === 'ui-aside-clip',
			);
		await waitUntil(() => doneFrom(mainId).length === 1, 5000);
		await Bun.sleep(300);
		expect(doneFrom(asideId)).toHaveLength(0);
		await aside.context.close();
		await main.context.close();
	}, 30_000);

	it('the hold mic asks for the microphone inside the press itself, before anything waits (iOS), echo and noise cancelled', async () => {
		await ensureIdle(REF);
		// No microphone permission granted ahead: nothing opens the mic at load, the press is first.
		const context = await browser.newContext({
			viewport: { width: 390, height: 844 },
			hasTouch: true,
		});
		await context.addInitScript(() => {
			const probe = window as unknown as {
				__inPress: boolean;
				__gumInPress: boolean[];
				__audio: unknown[];
			};
			probe.__inPress = false;
			probe.__gumInPress = [];
			probe.__audio = [];
			// Capture on window runs first; the bubbling one on window runs after React's own handler
			// (on the root), so between the two is the press's own turn.
			window.addEventListener('pointerdown', () => (probe.__inPress = true), { capture: true });
			window.addEventListener('pointerdown', () => (probe.__inPress = false));
			const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);

			navigator.mediaDevices.getUserMedia = (constraints) => {
				probe.__gumInPress.push(probe.__inPress);
				probe.__audio.push(constraints?.audio);

				return getUserMedia(constraints);
			};
		});
		const page = await context.newPage();
		watchErrors(page);
		await page.goto(`http://localhost:${gateway.port}/phone/${PHONE_KEY}`);
		await page.getByRole('button', { name: 'Use it in the browser instead' }).click();
		await page.waitForSelector('.vo.phone .mtop');
		store.dispatch({ type: 'switch_view', view: onSession });
		const mic = page.getByRole('button', { name: 'Hold to talk' });
		await mic.waitFor({ timeout: 5000 });
		const box = await mic.boundingBox();

		await page.mouse.move((box?.x ?? 0) + 18, (box?.y ?? 0) + 18);
		await page.mouse.down();
		await page.waitForFunction(
			() => (window as unknown as { __gumInPress: boolean[] }).__gumInPress.length > 0,
		);
		await page.mouse.up();
		expect(
			await page.evaluate(() => (window as unknown as { __gumInPress: boolean[] }).__gumInPress),
		).toEqual([true]);
		// A phone's speaker sits next to its mic: cancelling on even in push to talk.
		expect(
			await page.evaluate(() => (window as unknown as { __audio: unknown[] }).__audio),
		).toEqual([
			{ channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: false },
		]);
		await context.close();
	}, 30_000);

	it('Settings → Your phone: New code shows the QR and where the phone reaches this Mac', async () => {
		const { context, page } = await signIn();
		store.dispatch({ type: 'switch_view', view: { kind: 'settings' } });
		const section = page.locator('#vs-phone');

		await section.waitFor({ timeout: 5000 });
		expect(await section.getByText('No code yet').isVisible()).toBe(true);
		await section.getByRole('button', { name: 'New code' }).click();
		await section
			.getByRole('img', { name: "QR code of the phone's link" })
			.waitFor({ timeout: 5000 });
		expect(await section.getByText('Reached at').isVisible()).toBe(true);
		expect(await section.getByText('Recommended').isVisible()).toBe(true);
		store.dispatch({ type: 'switch_view', view: { kind: 'active' } });
		await context.close();
	}, 20_000);
});

describe('workstreams', () => {
	const MAIN = 'store-front/main';
	const DONE = `${MAIN}#4`;
	const task = (n: number, status: TaskStatus, title: string): TaskInfo => ({
		n,
		id: `ui${n}`,
		title,
		status,
		budget: { spent: 0 },
		rounds: { count: status === 'not_started' ? 0 : 1 },
		...(status === 'done' ? { summary: 'The cart checks stock before checkout.' } : {}),
		created: '2026-12-01T10:00:00Z',
		updated: '2026-12-01T10:00:00Z',
	});

	const listActions = <T extends Action['type']>(type: T) =>
		received.flatMap((entry) =>
			entry.message.type === 'action' && entry.message.action.type === type
				? [entry.message.action as Extract<Action, { type: T }>]
				: [],
		);

	beforeAll(() => {
		const listed = store.state.order.flatMap((ref) => {
			const session = store.state.sessions[ref];

			return session
				? [
						{
							ref,
							label: session.label,
							branch: session.branch,
							cwd: session.cwd,
							dirs: session.dirs,
							isPinned: session.isPinned,
							...(ref === MAIN
								? {
										tasks: [
											task(4, 'done', 'Semantic cart validation'),
											task(5, 'not_started', 'Barge-in when the caller coughs'),
										],
									}
								: {}),
						},
					]
				: [];
		});
		store.dispatch({ type: 'worktrees', worktrees: listed });
		store.dispatch({
			type: 'tools',
			tools: [{ id: 'ui-tool', name: 'Research', prompt: 'Research it.', last: 'task' }],
		});
		store.dispatch({ type: 'activate', ref: MAIN });
	});

	it('a tool opens on where it ran last; Enter runs it there, for the workstream on screen', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: MAIN } });
		const { context, page } = await signIn();
		await page.locator('.ws-tool', { hasText: 'Research' }).click();
		const chooser = page.getByRole('form', { name: 'Run Research' });

		await chooser.waitFor({ timeout: 5000 });
		expect(await chooser.getByRole('radio', { name: /In a new task/ }).isChecked()).toBe(true);
		const before = listActions('tool_run').length;
		await page.keyboard.press('Enter');
		await waitUntil(() => listActions('tool_run').length > before);
		expect(listActions('tool_run').at(-1)).toEqual({
			type: 'tool_run',
			toolId: 'ui-tool',
			where: 'task',
			workstream: MAIN,
		});
		await chooser.waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	}, 20_000);

	it('New task in a workstream → title and text, no workstream picker; Save sends task_add for the one on screen', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: MAIN } });
		const { context, page } = await signIn();
		await page.getByRole('button', { name: 'New task' }).click();
		const sheet = page.getByRole('dialog', { name: 'New task' });

		expect(await sheet.getByRole('combobox', { name: 'Workstream' }).count()).toBe(0);
		await sheet.getByRole('textbox', { name: 'Title' }).fill('Cart totals round wrong');
		await sheet
			.getByRole('textbox', { name: 'What it is about' })
			.fill('Three at 9.99 shows 29.96.');
		await sheet.getByRole('button', { name: 'Save task' }).click();
		await waitUntil(() => listActions('task_add').length > 0);
		expect(listActions('task_add').at(-1)).toEqual({
			type: 'task_add',
			workstream: MAIN,
			title: 'Cart totals round wrong',
			body: 'Three at 9.99 shows 29.96.',
		});
		await sheet.waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	}, 20_000);

	it('New task with the main session’s context ticked → task_add with forkMain', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: MAIN } });
		const { context, page } = await signIn();
		await page.getByRole('button', { name: 'New task' }).click();
		const sheet = page.getByRole('dialog', { name: 'New task' });
		const fork = sheet.getByRole('checkbox', {
			name: "Start with the main session's context (summarised)",
		});

		expect(await fork.isChecked()).toBe(false);
		await sheet.getByRole('textbox', { name: 'Title' }).fill('Split the cart module');
		await fork.check();
		await sheet.getByRole('button', { name: 'Save task' }).click();
		await waitUntil(() => listActions('task_add').at(-1)?.title === 'Split the cart module');
		expect(listActions('task_add').at(-1)).toEqual({
			type: 'task_add',
			workstream: MAIN,
			title: 'Split the cart module',
			forkMain: true,
		});
		await context.close();
	}, 20_000);

	it('a task opens as its own tinted screen with its status block; Hand over sends task_hand; Esc goes back to the main session', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: MAIN } });
		const { context, page } = await signIn();
		await page.locator(`.ws-row[data-ref="${DONE}"]`).click();
		await waitUntil(() => store.state.view.kind === 'session' && store.state.view.ref === DONE);
		const status = page.getByRole('region', { name: 'Status' });

		await status.getByText('The cart checks stock before checkout.').waitFor({ timeout: 5000 });
		const tint = await page.evaluate(() => ({
			column: getComputedStyle(document.querySelector('.ws-col') as HTMLElement).backgroundColor,
			tab: document.querySelector('.vo-tab[aria-current="true"]')?.getAttribute('data-ref'),
		}));
		expect(tint).toEqual({ column: 'rgb(15, 18, 32)', tab: MAIN });

		await status.getByRole('button', { name: 'Hand to the main session' }).click();
		await waitUntil(() => listActions('task_hand').length > 0);
		expect(listActions('task_hand').at(-1)).toEqual({ type: 'task_hand', ref: DONE });

		await page.locator('body').click();
		await page.keyboard.press('Escape');
		await waitUntil(() => store.state.view.kind === 'session' && store.state.view.ref === MAIN);
		await context.close();
	}, 20_000);

	it('on a phone: a workstream is its main session with its tasks above; a task is a tinted screen, back returns', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: MAIN, from: 'active' } });
		const context = await browser.newContext({
			permissions: ['microphone'],
			viewport: { width: 390, height: 844 },
			hasTouch: true,
		});
		const page = await context.newPage();
		watchErrors(page);
		await page.goto(`http://localhost:${gateway.port}/login?token=${TOKEN}`);
		await page.goto(`http://localhost:${gateway.port}/voice`);
		const row = page.locator(`.vo.phone .ph-tasks .ws-row[data-ref="${DONE}"]`);

		await row.waitFor({ timeout: 5000 });
		await row.click();
		await page.locator('.vo.phone.is-task').waitFor({ timeout: 5000 });
		await page.getByRole('region', { name: 'Status' }).waitFor({ timeout: 5000 });
		expect(await page.locator('.mtop .ttl b').innerText()).toBe('4 · Semantic cart validation');

		await page.getByRole('button', { name: 'Back' }).click();
		await waitUntil(() => store.state.view.kind === 'session' && store.state.view.ref === MAIN);
		await page.locator('.vo.phone.is-task').waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	}, 20_000);
});
