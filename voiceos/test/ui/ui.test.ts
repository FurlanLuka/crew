// The real UI bundle and gateway, with a store the test drives instead of Claude workers and the
// fake crew behind /api/crew. Chat's half; Set up's is setup.test.ts, the Voice OS tab's voice-os*.test.ts.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import index from '../../src/web/index.html';
import { listAllowedOrigins } from '../../src/gateway/auth.js';
import { createClientMessageHandler } from '../../src/gateway/client-messages.js';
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
import { createTestVoiceInput, startPageServer } from './page-server.js';
import { API } from './os-seed.js';
import { h, useFreshServer } from './voice-os-harness.js';

const TOKEN = 'b'.repeat(64);
// The dev logs dialog's follow pace in these tests (window.voiceosLogFollowMs).
const FOLLOW_MS = 100;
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

let browser: Browser;
let gateway: Gateway;
let store: Store;
const received: ReceivedMessage[] = [];
let heldActions: Action[] | null = null;
const audioChunks: number[] = [];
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

// Two animation frames: a scroll or a layout the page reacts to has been handled.
// The sections a workstream's sidebar (or the phone's ⋯ sheet) draws, in order, by their labels.
const readSections = (page: Page, container: string): Promise<string[]> =>
	page
		.locator(`${container} > section`)
		.evaluateAll((sections) =>
			sections.map((section) =>
				section.classList.contains('ws-main')
					? 'Main session'
					: (section.getAttribute('aria-label') ?? ''),
			),
		);

const nextFrames = (page: Page): Promise<void> =>
	page.evaluate(
		() =>
			new Promise<void>((resolve) => {
				requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
			}),
	);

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
	const handleMessage = createClientMessageHandler({
		store,
		voiceIn: createTestVoiceInput(store, () => gateway),
		isSpeechSimulated: true,
	});

	return startGateway({
		runCrew: crew.runCrew,
		findPhone: phones.findPhone,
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

			// A slow server, for the tests of what a page shows before the server answers.
			if (message.type === 'action' && heldActions) {
				heldActions.push(message.action);

				return;
			}

			handleMessage(message, client);
		},
		onAudio: (chunk) => {
			audioChunks.push(chunk.byteLength);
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

const signIn = async (beforeLoad?: () => void): Promise<SignedInTab> => {
	const context = await browser.newContext({ permissions: ['microphone'] });

	if (beforeLoad) {
		await context.addInitScript(beforeLoad);
	}

	const page = await context.newPage();
	watchErrors(page);
	// The login lands on Home; Chat is /voice, on whatever screen every tab is showing.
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

	it('Home → Chat plays its moment, then Home: one row per workstream under its project, never the setup session', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'active' } });
		const context = await browser.newContext({ permissions: ['microphone'] });
		const page = await context.newPage();
		watchErrors(page);
		await page.goto(`http://localhost:${gateway.port}/login?token=${TOKEN}`);
		await page.getByRole('main', { name: 'Home' }).waitFor({ timeout: 10_000 });
		expect(await page.locator('.launch-choice').allInnerTexts()).toEqual([
			expect.stringContaining('Chat'),
			expect.stringContaining('Set up'),
			expect.stringContaining('Voice OS'),
		]);

		await page.locator('.launch-choice', { hasText: 'Chat' }).click();
		await page.locator('.vo-moment .wordmark', { hasText: 'Chat' }).waitFor({ timeout: 5000 });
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
		await sheet.getByText('Run a command?').waitFor({ timeout: 5000 });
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
		// Following reads every 100 ms here: 300 ms without a read is three missed ones.
		// The init script runs in the page: FOLLOW_MS is spelled out there.
		const { context, page } = await signIn(() => {
			Object.assign(window, { voiceosLogFollowMs: 100 });
		});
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

			// Following reads again; closed, nothing more is asked.
			const followed = reads().length;
			await waitUntil(() => reads().length > followed + 1);
			await page.keyboard.press('Escape');
			await dialog.waitFor({ state: 'detached', timeout: 5000 });
			expect(store.state.view).toEqual(view);
			const closed = reads().length;
			await Bun.sleep(FOLLOW_MS * 3);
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
			await Bun.sleep(FOLLOW_MS * 3);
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

	it('typed command → sent as an utterance, as typed', async () => {
		const { context, page } = await signIn();
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		const input = page.getByLabel('Type a message');
		await input.fill('checkout-api/main, run the tests');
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
		const view = store.state.view;
		const before = received.length;
		await page.locator('body').click();
		await page.keyboard.press('Escape');
		// The page's client id is whatever sent its first message; the Esc went up a level, so the
		// screen is put back.
		await waitUntil(() => received.length > before);
		const client = received.at(-1)?.client ?? '';
		store.dispatch({ type: 'switch_view', view });

		return { context, page, client };
	};

	it('the input grows with the words up to six lines, then scrolls; Shift+Enter is a new line, Enter sends', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		const { context, page, client } = await openMicTab();
		const field = page.getByRole('textbox', { name: 'Type a message' });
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
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		const { context, page, client } = await openMicTab();
		const field = page.getByRole('textbox', { name: 'Type a message' });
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

	it('dictation → the mic sends ptt_start at the device rate; a pause ends nothing; Done sends ptt_stop after the tail', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		const { context, page, client } = await openMicTab();

		await page.getByRole('button', { name: 'Dictate' }).click();
		await waitUntil(() => listFromClient(client, 'ptt_start').length === 1);
		const start = listFromClient(client, 'ptt_start')[0]!.message as { sampleRate?: number };
		expect(start.sampleRate).toBeGreaterThan(0);
		expect(start).not.toHaveProperty('dictation');
		// A pause is not an end: it keeps going until Done.
		await Bun.sleep(700);
		expect(listFromClient(client, 'ptt_stop')).toHaveLength(0);
		expect(await page.locator('.dictation-clock').isVisible()).toBe(true);

		await page.getByRole('button', { name: 'Done', exact: true }).click();
		await waitUntil(() => listFromClient(client, 'ptt_stop').length === 1);
		expect(await page.locator('.dictation-clock').count()).toBe(0);
		await page.getByRole('button', { name: 'Dictate' }).waitFor({ timeout: 5000 });
		await context.close();
	}, 20_000);

	it('dictation discarded → nothing heard yet goes at once; with words, a second click confirms; ptt_cancel either way', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		const { context, page, client } = await openMicTab();
		const mic = page.getByRole('button', { name: 'Dictate' });

		await mic.click();
		await waitUntil(() => listFromClient(client, 'ptt_start').length === 1);
		await page.getByRole('button', { name: 'Discard' }).click();
		await waitUntil(() => listFromClient(client, 'ptt_cancel').length === 1);

		await mic.click();
		await waitUntil(() => listFromClient(client, 'ptt_start').length === 2);
		gateway.send(client, {
			type: 'dictation_words',
			text: 'so the retries should back off longer',
		});
		const field = page.getByRole('textbox', { name: 'Type a message' });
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
		await context.close();
	}, 20_000);

	it("a dictation's words → into the box word for word, never sent", async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		const { context, page, client } = await openMicTab();
		const sentBefore = listFromClient(client, 'utterance').length;
		gateway.send(client, { type: 'dictation_kept', text: 'Ship it, then  tell me' });
		await page.waitForFunction(
			() =>
				document.querySelector<HTMLTextAreaElement>('footer textarea')?.value ===
				'Ship it, then  tell me',
		);
		await Bun.sleep(200);
		expect(listFromClient(client, 'utterance')).toHaveLength(sentBefore);
		await context.close();
	}, 20_000);

	it('words kept while something is typed → appended after it, the typed words first', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		const { context, page, client } = await openMicTab();
		const field = page.getByRole('textbox', { name: 'Type a message' });
		await field.fill('check the retries');
		gateway.send(client, { type: 'dictation_kept', text: 'and the backoff test' });
		await page.waitForFunction(
			() =>
				document.querySelector<HTMLTextAreaElement>('footer textarea')?.value ===
				'check the retries and the backoff test',
		);
		await context.close();
	}, 20_000);

	it("typed words → into the on-screen session's stream, the box emptied", async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		await ensureIdle('store-front/main');
		const { context, page } = await openMicTab();
		const field = page.getByRole('textbox', { name: 'Type a message' });

		await field.fill('tidy the retry module');
		await field.press('Enter');

		await page
			.locator('.line.user', { hasText: 'tidy the retry module' })
			.waitFor({ timeout: 5000 });
		const session = store.state.sessions['store-front/main'];
		expect(
			[...(session?.stream ?? []), ...(session?.queue ?? [])].some(
				(item) => 'text' in item && item.text === 'tidy the retry module',
			),
		).toBe(true);
		expect(await field.inputValue()).toBe('');
		await context.close();
	}, 20_000);

	it('typed "yes" while a permission waits → nothing answered; the words stay and the page says why', async () => {
		const ref = 'store-front/main';
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref } });
		await ensureIdle(ref);
		store.dispatch({
			type: 'ask_opened',
			ask: {
				id: 'ui-typed-yes',
				ref,
				at: 1,
				kind: 'permission',
				toolName: 'Bash',
				summary: 'run git push',
				input: { command: 'git push' },
				suggestions: [],
			},
		});
		const { context, page, client } = await openMicTab();
		const field = page.getByRole('textbox', { name: 'Type a message' });

		await field.fill('yes');
		await page.getByText('Answer it with the buttons above').waitFor({ timeout: 5000 });
		await field.press('Enter');
		await Bun.sleep(200);

		expect(listFromClient(client, 'utterance')).toHaveLength(0);
		expect(await field.inputValue()).toBe('yes');
		expect(store.state.asks.map((ask) => ask.id)).toContain('ui-typed-yes');
		store.dispatch({ type: 'answer_permission', askId: 'ui-typed-yes', decision: 'allow' });
		await context.close();
	}, 20_000);

	it("a dictation's live words and its kept words → only the tab that pressed, with two tabs open", async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		const pressing = await openMicTab();
		const watching = await openMicTab();
		const boxOf = (tab: MicTab) => tab.page.getByRole('textbox', { name: 'Type a message' });

		await pressing.page.getByRole('button', { name: 'Dictate' }).click();
		await waitUntil(() => listFromClient(pressing.client, 'ptt_start').length === 1);
		await pressing.page.evaluate(() =>
			(
				window as unknown as { voiceos: { say: (text: string, holdMs: number) => void } }
			).voiceos.say('only for the first tab', 800),
		);
		await pressing.page.waitForFunction(() =>
			document
				.querySelector<HTMLTextAreaElement>('footer textarea')
				?.value.includes('only for the first tab'),
		);
		expect(await boxOf(watching).inputValue()).toBe('');

		await pressing.page.getByRole('button', { name: 'Done', exact: true }).click();
		await pressing.page.waitForFunction(
			() =>
				document.querySelector<HTMLTextAreaElement>('footer textarea')?.value ===
				'only for the first tab',
		);
		await Bun.sleep(300);
		expect(await boxOf(watching).inputValue()).toBe('');
		await pressing.context.close();
		await watching.context.close();
	}, 20_000);

	it('kept words sent, then away to Home and back → the box is empty: kept words land once', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		await ensureIdle('store-front/main');
		const { context, page, client } = await openMicTab();
		const field = page.getByRole('textbox', { name: 'Type a message' });

		gateway.send(client, { type: 'dictation_kept', text: 'land this once' });
		await page.waitForFunction(
			() =>
				document.querySelector<HTMLTextAreaElement>('footer textarea')?.value === 'land this once',
		);
		await field.press('Enter');
		await waitUntil(() => listFromClient(client, 'utterance').length === 1);

		await page.locator('.vo-brand').click();
		await page.locator('.launch-choice', { hasText: 'Chat' }).click();
		await field.waitFor({ timeout: 5000 });
		await Bun.sleep(300);

		expect(await field.inputValue()).toBe('');
		await context.close();
	}, 20_000);

	it('a dictation the server cannot run → why, beside the box; the dictation is over', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		const { context, page, client } = await openMicTab();

		await page.getByRole('button', { name: 'Dictate' }).click();
		await waitUntil(() => listFromClient(client, 'ptt_start').length === 1);
		await page.locator('.dictation-clock').waitFor({ timeout: 5000 });
		gateway.send(client, {
			type: 'dictation_error',
			message: 'Speech recognition failed: bad key',
		});

		await page
			.getByRole('alert')
			.filter({ hasText: 'Speech recognition failed: bad key' })
			.waitFor({ timeout: 5000 });
		expect(await page.locator('.dictation-clock').count()).toBe(0);
		await page.getByRole('button', { name: 'Dictate' }).waitFor({ timeout: 5000 });

		await page.getByRole('button', { name: 'Dictate' }).click();
		await waitUntil(() => listFromClient(client, 'ptt_start').length === 2);
		expect(await page.getByRole('alert').filter({ hasText: 'bad key' }).count()).toBe(0);
		await page.getByRole('button', { name: 'Discard' }).click();
		await context.close();
	}, 20_000);

	it('a message the gateway refused → logged only: the dictation goes on, nothing beside the box', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		const { context, page, client } = await openMicTab();

		await page.getByRole('button', { name: 'Dictate' }).click();
		await waitUntil(() => listFromClient(client, 'ptt_start').length === 1);
		await page.locator('.dictation-clock').waitFor({ timeout: 5000 });
		gateway.send(client, { type: 'error', message: 'unknown message type' });
		await Bun.sleep(300);

		expect(await page.getByRole('alert').filter({ hasText: 'unknown message' }).count()).toBe(0);
		expect(await page.locator('.dictation-clock').count()).toBe(1);
		await page.getByRole('button', { name: 'Discard' }).click();
		await context.close();
	}, 20_000);

	it('leaving Chat mid-dictation → ptt_cancel: no words come back to a box that is gone', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		const { context, page, client } = await openMicTab();

		await page.getByRole('button', { name: 'Dictate' }).click();
		await waitUntil(() => listFromClient(client, 'ptt_start').length === 1);
		await page.locator('.dictation-clock').waitFor({ timeout: 5000 });
		await page.locator('.vo-brand').click();

		await waitUntil(() => listFromClient(client, 'ptt_cancel').length === 1);
		await context.close();
	}, 20_000);

	it('another session opened mid-dictation → ptt_cancel; its words land in neither box', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		const { context, page, client } = await openMicTab();

		await page.getByRole('button', { name: 'Dictate' }).click();
		await waitUntil(() => listFromClient(client, 'ptt_start').length === 1);
		gateway.send(client, { type: 'dictation_words', text: 'for the store front' });
		await page.waitForFunction(
			() =>
				document.querySelector<HTMLTextAreaElement>('footer textarea')?.value ===
				'for the store front',
		);

		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'checkout-api/main' } });
		await waitUntil(() => listFromClient(client, 'ptt_cancel').length === 1);
		await page.getByRole('button', { name: 'Dictate' }).waitFor({ timeout: 5000 });
		expect(await page.locator('.dictation-clock').count()).toBe(0);
		expect(await page.locator('footer textarea').inputValue()).toBe('');

		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		await page.waitForFunction(
			() =>
				document.querySelector('footer textarea')?.getAttribute('placeholder') ===
				'Message store-front/main…',
		);
		expect(await page.locator('footer textarea').inputValue()).toBe('');
		await context.close();
	}, 20_000);

	it('another session opened after Done, its words still finalizing → ptt_cancel too', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		const { context, page, client } = await openMicTab();

		await page.getByRole('button', { name: 'Dictate' }).click();
		await waitUntil(() => listFromClient(client, 'ptt_start').length === 1);
		gateway.send(client, { type: 'dictation_words', text: 'still finalizing' });
		await page.waitForFunction(
			() =>
				document.querySelector<HTMLTextAreaElement>('footer textarea')?.value ===
				'still finalizing',
		);
		await page.getByRole('button', { name: 'Done', exact: true }).click();
		await waitUntil(() => listFromClient(client, 'ptt_stop').length === 1);

		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'checkout-api/main' } });
		await waitUntil(() => listFromClient(client, 'ptt_cancel').length === 1);
		expect(await page.locator('footer textarea').inputValue()).toBe('');
		await context.close();
	}, 20_000);

	it('Done before any words came, then another session → ptt_cancel; words already on their way land in neither box', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		const { context, page, client } = await openMicTab();
		const field = page.locator('footer textarea');
		const placeholderIs = (text: string) =>
			page.waitForFunction(
				(expected) =>
					document.querySelector('footer textarea')?.getAttribute('placeholder') === expected,
				text,
			);

		await page.getByRole('button', { name: 'Dictate' }).click();
		await waitUntil(() => listFromClient(client, 'ptt_start').length === 1);
		await page.getByRole('button', { name: 'Done', exact: true }).click();
		await waitUntil(() => listFromClient(client, 'ptt_stop').length === 1);

		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'checkout-api/main' } });
		await waitUntil(() => listFromClient(client, 'ptt_cancel').length === 1);
		await placeholderIs('Message checkout-api/main…');
		gateway.send(client, { type: 'dictation_kept', text: 'for the store front' });

		// The view's state comes after the words on the same socket: once it shows, they were read.
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		await placeholderIs('Message store-front/main…');
		expect(await field.inputValue()).toBe('');
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'checkout-api/main' } });
		await placeholderIs('Message checkout-api/main…');
		expect(await field.inputValue()).toBe('');
		await context.close();
	}, 20_000);

	it("words typed for one session stay with it: another session's box is empty, and they are back on return", async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		const { context, page } = await signIn();
		const field = page.getByRole('textbox', { name: 'Type a message' });

		const openOn = async (ref: string) => {
			store.dispatch({ type: 'switch_view', view: { kind: 'session', ref } });
			await page.waitForFunction(
				(expected) =>
					document.querySelector('footer textarea')?.getAttribute('placeholder') === expected,
				`Message ${ref}…`,
			);
		};

		await openOn('store-front/main');
		await field.fill('for the store front');
		await openOn('checkout-api/main');
		expect(await field.inputValue()).toBe('');
		await field.fill('for checkout');

		await openOn('store-front/main');
		expect(await field.inputValue()).toBe('for the store front');
		await openOn('checkout-api/main');
		expect(await field.inputValue()).toBe('for checkout');
		await context.close();
	}, 20_000);

	it('Esc mid-dictation → never leaves the screen: Done has the focus, Esc is Discard (armed once words came), and does nothing after Done', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		const { context, page, client } = await openMicTab();
		const field = page.locator('footer textarea');
		const views = () =>
			listFromClient(client, 'action').filter(
				(entry) => entry.message.type === 'action' && entry.message.action.type === 'switch_view',
			).length;

		const viewsBefore = views();

		await page.getByRole('button', { name: 'Dictate' }).click();
		await waitUntil(() => listFromClient(client, 'ptt_start').length === 1);
		await page.waitForFunction(() => document.activeElement?.textContent === 'Done');
		// Nothing heard yet: Esc throws away nothing, at once.
		await page.keyboard.press('Escape');
		await waitUntil(() => listFromClient(client, 'ptt_cancel').length === 1);

		await page.getByRole('button', { name: 'Dictate' }).click();
		await waitUntil(() => listFromClient(client, 'ptt_start').length === 2);
		gateway.send(client, { type: 'dictation_words', text: 'keep these words' });
		await page.waitForFunction(
			() =>
				document.querySelector<HTMLTextAreaElement>('footer textarea')?.value ===
				'keep these words',
		);
		// The words are read out to a screen reader as they come.
		expect(await page.locator('footer [aria-live="polite"]').textContent()).toBe(
			'keep these words',
		);
		await page.keyboard.press('Escape');
		await page.getByRole('button', { name: 'Discard all?' }).waitFor({ timeout: 5000 });
		expect(listFromClient(client, 'ptt_cancel')).toHaveLength(1);
		await page.keyboard.press('Escape');
		await waitUntil(() => listFromClient(client, 'ptt_cancel').length === 2);

		// After Done the final words are on their way: Esc waits for them.
		await page.getByRole('button', { name: 'Dictate' }).click();
		await waitUntil(() => listFromClient(client, 'ptt_start').length === 3);
		await page.getByRole('button', { name: 'Done', exact: true }).click();
		await waitUntil(() => listFromClient(client, 'ptt_stop').length === 1);
		await page.keyboard.press('Escape');
		gateway.send(client, { type: 'dictation_kept', text: 'settled words' });
		await page.waitForFunction(
			() =>
				document.querySelector<HTMLTextAreaElement>('footer textarea')?.value === 'settled words',
		);
		expect(views()).toBe(viewsBefore);
		expect(await field.getAttribute('placeholder')).toBe('Message store-front/main…');
		await context.close();
	}, 20_000);

	it('Done with nothing heard → the server answers with no words, the box keeps what was typed, and Esc works at once', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		const { context, page, client } = await openMicTab();
		const field = page.locator('footer textarea');
		const views = () =>
			listFromClient(client, 'action').filter(
				(entry) => entry.message.type === 'action' && entry.message.action.type === 'switch_view',
			).length;

		await field.fill('typed first ');
		await page.getByRole('button', { name: 'Dictate' }).click();
		await waitUntil(() => listFromClient(client, 'ptt_start').length === 1);
		await page.getByRole('button', { name: 'Done', exact: true }).click();
		await waitUntil(() => listFromClient(client, 'ptt_stop').length === 1);
		gateway.send(client, { type: 'dictation_kept', text: '' });
		await page.getByRole('button', { name: 'Dictate' }).waitFor({ timeout: 2000 });
		expect(await field.inputValue()).toBe('typed first ');

		const viewsBefore = views();

		// Off the box: Esc there is the box's own.
		await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
		await page.keyboard.press('Escape');
		await waitUntil(() => views() > viewsBefore, 2000);
		await context.close();
	}, 20_000);

	it('words typed with no session on screen → they stay, and the page says to open one', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'active' } });
		const { context, page, client } = await openMicTab();
		const field = page.getByRole('textbox', { name: 'Type a message' });

		await field.fill('keep me');
		await page.getByText('Open a session to send it').waitFor({ timeout: 5000 });
		await field.press('Enter');
		await Bun.sleep(200);

		expect(listFromClient(client, 'utterance')).toHaveLength(0);
		expect(await field.inputValue()).toBe('keep me');
		await context.close();
	}, 20_000);

	it('no Soniox key → the mic is disabled and a notice points at Settings', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		store.dispatch({ type: 'setup', missing: ['~/.config/crew-voiceos/soniox.key'] });
		const { context, page } = await signIn();

		try {
			const mic = page.getByRole('button', { name: 'Dictation needs a Soniox key' });
			await mic.waitFor({ timeout: 5000 });
			expect(await mic.isDisabled()).toBe(true);
			await page
				.locator('.vo-notice', { hasText: 'Dictation needs a Soniox key' })
				.waitFor({ timeout: 5000 });
		} finally {
			store.dispatch({ type: 'setup', missing: [] });
			await context.close();
		}
	}, 20_000);

	it("a session's spoken line → the first line of its message, never the tag", async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'store-front/main' } });
		const { context, page } = await signIn();
		store.dispatch({
			type: 'assistant_text',
			ref: 'store-front/main',
			text: '<spoken>Tests pass.</spoken>\n\nAll 96 green.',
		});
		const line = page.locator('.stream', { hasText: 'All 96 green.' });
		await line.waitFor({ timeout: 5000 });
		const text = await page.locator('.stream').innerText();
		expect(text).not.toContain('<spoken');
		expect(text.indexOf('Tests pass.')).toBeGreaterThanOrEqual(0);
		expect(text.indexOf('Tests pass.')).toBeLessThan(text.indexOf('All 96 green.'));
		await context.close();
	}, 20_000);

	it('a change to the machines not saved → a notice with why; its ✕ dismisses it', async () => {
		const { context, page } = await signIn();
		store.dispatch({
			type: 'machine_notice',
			text: 'That change to your machines was not saved: disk full.',
		});
		const notice = page.getByRole('alert').filter({ hasText: 'was not saved: disk full.' });
		await notice.waitFor({ timeout: 5000 });

		await page.locator('.machine-notice').getByRole('button', { name: 'Dismiss' }).click();
		await waitUntil(() => store.state.machineNotice === null);
		await notice.waitFor({ state: 'detached', timeout: 5000 });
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

	it('the setup session never shows in Chat: no tab, no row, no screen; a worktree session has its dev servers', async () => {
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

	it('a sub-agent → its Agent line in the stream says · open, the sidebar gets no section for it, and the Stop button stays put', async () => {
		const { context, page } = await signIn();
		const ref = 'checkout-api/main';
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref } });
		await ensureIdle(ref);
		store.dispatch({ type: 'send', ref, text: 'look around' });
		const stop = page.getByRole('button', { name: /Stop turn/ });
		await stop.waitFor({ timeout: 5000 });
		const stopBefore = await stop.boundingBox();

		store.dispatch({
			type: 'tool',
			ref,
			name: 'Agent',
			summary: 'start a subagent: Map the checkout flow',
			toolUseId: 'ui-toolu-1',
		});
		store.dispatch({
			type: 'subagent_started',
			ref,
			taskId: 'ui-t1',
			agentType: 'Explore',
			description: 'Map the checkout flow',
			isBackground: false,
			toolUseId: 'ui-toolu-1',
		});
		store.dispatch({ type: 'subagent_step', ref, taskId: 'ui-t1', step: 'read src/retry.ts' });
		const line = page.getByRole('button', { name: /start a subagent: Map the checkout flow/ });
		await line.waitFor({ timeout: 5000 });
		expect(await line.locator('.opens-hint').textContent()).toBe('· open');
		expect(await page.locator('[aria-label="sub-agents"]').count()).toBe(0);
		expect(await readSections(page, '.ws-side')).not.toContain('sub-agents');
		expect((await stop.boundingBox())?.y).toBe(stopBefore?.y);

		store.dispatch({ type: 'subagent_ended', ref, taskId: 'ui-t1' });
		store.dispatch({ type: 'turn_ended', ref, costUsd: 0, text: '' });
		await context.close();
	}, 20_000);

	it('a sub-agent → its Agent row opens its transcript, live and after it ends; Esc closes only it', async () => {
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

		// Space on the focused Close is the dialog's: it closes it.
		expect(
			await dialog
				.getByRole('button', { name: 'Close' })
				.evaluate((el) => el === document.activeElement),
		).toBe(true);
		await page.keyboard.down('Space');
		await Bun.sleep(300);
		await page.keyboard.up('Space');
		await dialog.waitFor({ state: 'detached', timeout: 5000 });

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

		// Ended: the row still opens it, now with its report.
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
		await nextFrames(page);
		store.dispatch({ type: 'assistant_text', ref: 'store-front/main', text: 'while reading' });
		await stream.getByText('while reading').waitFor({ timeout: 5000 });
		await nextFrames(page);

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
		// It opens over the page, never in a tab: an app on a home screen has no way back from one.
		await stream.locator('.shown-image').first().click();
		const popup = page.getByRole('dialog', { name: 'login page' });
		await popup.waitFor({ timeout: 5000 });
		expect(context.pages()).toHaveLength(1);
		await popup.getByRole('button', { name: 'Close' }).click();
		await popup.waitFor({ state: 'detached', timeout: 5000 });
		await stream.locator('.shown-image').first().click();
		await popup.waitFor({ timeout: 5000 });
		await page.keyboard.press('Escape');
		await popup.waitFor({ state: 'detached', timeout: 5000 });
		expect(store.state.view).toMatchObject({ kind: 'session', ref: 'store-front/main' });
		await context.close();
	}, 20_000);

	it('an open permission docks above the bar, below the stream that stays on screen', async () => {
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

	it("a question docks below the stream, right above the bar's box; its X declines it", async () => {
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

	it('sessions asking sessions: a card on the asker with the live step and View steps, nothing on the asked; work it would need ends the card, never an Allow', async () => {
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

		// The asked session: no card in its conversation and no section in its sidebar.
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: ASKED } });
		await page.locator(`.ws-main [data-ref="${ASKED}"]`).waitFor({ timeout: 5000 });
		expect(await page.locator('.stream .pc[data-request="ask"]').count()).toBe(0);
		expect(await page.locator('[aria-label="asked by other sessions"]').count()).toBe(0);
		expect(await readSections(page, '.ws-side')).not.toContain('asked by other sessions');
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

		// The asked session shows nothing of it.
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: ASKED } });
		await page.locator(`.ws-main [data-ref="${ASKED}"]`).waitFor({ timeout: 5000 });
		expect(await page.locator('[aria-label="asked by other sessions"]').count()).toBe(0);
		// Both took a message: their turns end so the tests after find them idle, and the asker's last
		// words no longer name the asked session (other screens' Elsewhere rows show them).
		store.dispatch({ type: 'turn_ended', ref: ASKED, costUsd: 0, text: 'Done.' });
		store.dispatch({ type: 'turn_ended', ref: ASKER, costUsd: 0, text: 'Done.' });
		store.dispatch({ type: 'send', ref: ASKER, text: 'carry on' });
		store.dispatch({ type: 'turn_ended', ref: ASKER, costUsd: 0, text: 'Done.' });
		await context.close();
	}, 20_000);

	it('a narrow window (390, loaded wide): an asking card with a wide answer, and its steps, never scroll the page sideways', async () => {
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

	it('queued messages → "2 queued" in the box; its list cancels exactly that one', async () => {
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

		store.dispatch({ type: 'turn_ended', ref: 'checkout-api/main', costUsd: 0, text: 'Done.' });
		await context.close();
	}, 20_000);

	it('a turn that ends on a question → no strip of its own: the question is in the stream, its Home row says so', async () => {
		const { context, page } = await signIn();
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'checkout-api/main' } });
		const question = '<spoken asks>Merge it?</spoken asks>\n\nThe branch is green.';
		store.dispatch({ type: 'assistant_text', ref: 'checkout-api/main', text: question });
		store.dispatch({ type: 'turn_ended', ref: 'checkout-api/main', costUsd: 0, text: question });
		await page.locator('.stream', { hasText: 'Merge it?' }).waitFor({ timeout: 5000 });

		// The waiting one says so in its own row and leads Waiting on you.
		store.dispatch({ type: 'switch_view', view: { kind: 'active' } });
		await page
			.locator('.ws-home-row.waiting[data-ref="checkout-api/main"]', { hasText: 'Merge it?' })
			.waitFor({ timeout: 5000 });
		await page
			.locator('section[aria-label="Waiting on you"]', { hasText: 'checkout-api/main' })
			.waitFor({ timeout: 5000 });
		store.dispatch({ type: 'send', ref: 'checkout-api/main', text: 'yes' });
		store.dispatch({ type: 'turn_ended', ref: 'checkout-api/main', costUsd: 0, text: 'Merged.' });
		await context.close();
	}, 20_000);

	it("the workstream's sidebar never scrolls sideways: long server, tool and task names stay inside it; a sub-agent adds no section", async () => {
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
			await page.locator('[aria-label="dev servers"] [data-server]').waitFor({ timeout: 5000 });
			await page.locator('.ws-tool').first().waitFor({ timeout: 5000 });
			// A sub-agent at work adds nothing: the sidebar is these four and only these.
			expect(await readSections(page, '.ws-side')).toEqual([
				'Tools',
				'Main session',
				'Tasks',
				'dev servers',
			]);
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

	it('panel buttons dispatch the dev actions; Fix shows only with an offer', async () => {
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
		expect(await page.getByLabel('Type a message').count()).toBe(0);

		await page.locator('.vo-bar').getByRole('button', { name: 'Activate' }).click();
		await waitUntil(() => store.state.sessions['admin/main']?.status === 'idle');
		expect(effects.slice(before)).toContain('worker_start');
		await page.getByLabel('Type a message').waitFor({ timeout: 5000 });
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

	it('a deep link reloads onto its screen: /voice/settings and /voice/session/<ref> switch the view', async () => {
		const { context, page } = await signIn();
		await page.goto(`http://localhost:${gateway.port}/voice/settings`);
		await waitUntil(() => store.state.view.kind === 'settings');
		await page.locator('section[aria-label="Chat settings"]').waitFor({ timeout: 5000 });

		await page.goto(`http://localhost:${gateway.port}/voice/session/checkout-api/main`);
		await waitUntil(
			() => store.state.view.kind === 'session' && store.state.view.ref === 'checkout-api/main',
		);
		await page.locator('.vo-head .m', { hasText: 'checkout-api/main' }).waitFor({ timeout: 5000 });
		await page.reload();
		await page.locator('.vo-head .m', { hasText: 'checkout-api/main' }).waitFor({ timeout: 5000 });
		await context.close();
	}, 20_000);

	it('an address naming a section (/voice/settings#vs-keys) → Settings opens on it, focused there', async () => {
		const { context, page } = await signIn();
		await page.goto(`http://localhost:${gateway.port}/voice/settings#vs-keys`);
		await waitUntil(() => store.state.view.kind === 'settings');
		await page.waitForFunction(() => document.activeElement?.id === 'vs-keys');
		await page.waitForFunction(() => {
			const rect = document.getElementById('vs-keys')?.getBoundingClientRect();

			return rect !== undefined && rect.top >= 0 && rect.top < window.innerHeight / 2;
		});
		await page.waitForFunction(
			() =>
				document.querySelector('nav[aria-label="Settings sections"] button[aria-current="true"]')
					?.textContent === 'Keys',
		);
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

	it("an inactive session's bar → the paperclip sits beside Activate, not mid-bar", async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: 'checkout-api/main' } });
		const { context, page } = await signIn();
		const bar = page.locator('.composer.inactive');
		await bar.waitFor({ timeout: 5000 });

		const clip = await bar.getByRole('button', { name: 'Attach files' }).boundingBox();
		const activate = await bar.getByRole('button', { name: 'Activate', exact: true }).boundingBox();

		// The gap between them is the controls' own (8px), whatever the bar's width.
		expect(activate!.x - (clip!.x + clip!.width)).toBeLessThanOrEqual(12);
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

	it('settings: the gear opens them; the side menu reaches every section, none about listening or voice', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'active' } });
		const { context, page } = await signIn();
		await page.getByRole('button', { name: 'Chat settings' }).click();
		await waitUntil(() => store.state.view.kind === 'settings');
		const settings = page.locator('section[aria-label="Chat settings"]');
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
		expect(await nav.getByRole('button').allInnerTexts()).toEqual([
			'Your phone',
			'Keys',
			'Discord',
			'Names',
			'Machines',
			'Opening crew',
		]);
		expect(await settings.locator('#vs-listening, #vs-voice').count()).toBe(0);
		expect(
			await settings
				.locator('.key-row')
				.evaluateAll((rows) => rows.map((row) => row.getAttribute('data-key'))),
		).toEqual(['soniox', 'jev', 'anthropic']);
		// crew lists the Anthropic key as optional: unset, it says so; one crew never checks says Save.
		const anthropic = settings.locator('.key-row[data-key="anthropic"]');
		expect(await anthropic.innerText()).toContain('not set');
		await settings
			.locator('.key-row[data-key="jev"]')
			.getByRole('button', { name: 'Replace' })
			.click();
		await settings.getByRole('button', { name: 'Save', exact: true }).waitFor({ timeout: 5000 });
		await settings.getByRole('button', { name: 'Cancel' }).click();
		await anthropic.getByRole('button', { name: 'Add', exact: true }).click();
		await settings.getByRole('button', { name: 'Check and save' }).waitFor({ timeout: 5000 });
		await context.close();
	}, 20_000);

	it("settings → Discord: the messages channel is picked from the server's channels and saved through crew", async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'settings' } });
		const { context, page } = await signIn();
		const picker = page.getByRole('combobox', { name: 'Messages channel' });
		await picker.waitFor({ timeout: 5000 });
		await picker
			.locator('option', { hasText: '#general' })
			.waitFor({ state: 'attached', timeout: 5000 });

		expect(await picker.locator('option').allInnerTexts()).toEqual(["Voice OS's chat", '#general']);
		expect(await picker.inputValue()).toBe('1001');
		await page
			.getByText('crew server discord send posts to #general on Example')
			.waitFor({ timeout: 5000 });
		await picker.selectOption('voice');
		await waitUntil(() =>
			crew.calls.some(
				(call) => call.command.type === 'discord_text_channel' && call.command.channel === 'voice',
			),
		);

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
	it('a session at 1440×900: only the history scrolls; header, panels and the bar stay put', async () => {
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
		const scrolledFrom = await page.evaluate(
			() => (document.querySelector('.vo-stream') as HTMLElement).scrollTop,
		);
		await page.mouse.wheel(0, -2000);
		// The wheel moved the history: whatever moves with it has moved by now.
		await page.waitForFunction(
			(from) => (document.querySelector('.vo-stream') as HTMLElement).scrollTop < from,
			scrolledFrom,
		);
		await nextFrames(page);
		expect(
			await page.evaluate(() =>
				Math.round((document.querySelector('.vo-head') as HTMLElement).getBoundingClientRect().top),
			),
		).toBe(sizes.headTop);
		await context.close();
	}, 20_000);

	it('a narrow window (390, loaded wide): one column, nothing wider than the screen, the bar docked', async () => {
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
		}));

		expect(layout).toEqual({ width: 390, split: 1, barBottom: 844 });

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
		const field = page.getByRole('textbox', { name: 'Type a message' });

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
		await page.getByRole('textbox', { name: 'Type a message' }).press('Enter');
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
		const field = page.getByRole('textbox', { name: 'Type a message' });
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
		// The words took the file along: it went with them, none waits for the next.
		const line = page.locator('.line.user', { hasText: 'read this' });
		await line.locator('.att-chip', { hasText: 'slow.txt' }).waitFor({ timeout: 5000 });
		expect(store.state.attachments[REF]).toBeUndefined();
		await context.close();
	}, 20_000);

	it('Enter while a file uploads, then another session on screen → nothing sent, the words stay in their own box', async () => {
		const OTHER = 'checkout-api/main';

		// Another session with its own box: active and quiet, whatever earlier tests left.
		if (!store.state.active.includes(OTHER)) {
			store.dispatch({ type: 'activate', ref: OTHER });
		}

		await ensureIdle(OTHER);
		const { context, page } = await openSession();
		const release = Promise.withResolvers<void>();

		await page.route('**/api/attach*', async (route) => {
			await release.promise;
			await route.continue();
		});
		await handOver(page, 'paste', [{ name: 'slow.txt', type: 'text/plain', base64: btoa('slow') }]);
		await page.locator('.att-chip.uploading', { hasText: 'slow.txt' }).waitFor({ timeout: 5000 });

		const before = received.length;
		const field = page.getByRole('textbox', { name: 'Type a message' });
		await field.fill('read this');
		await field.press('Enter');
		await page.getByText('sending once uploaded…').waitFor({ timeout: 5000 });

		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: OTHER } });
		await page.waitForFunction(() => document.querySelector('textarea')?.value === '');
		await field.fill('not for store-front');
		release.resolve();
		await waitUntil(() => Boolean(store.state.attachments[REF]));
		await Bun.sleep(300);
		expect(received.slice(before).some((entry) => entry.message.type === 'utterance')).toBe(false);
		expect(await field.inputValue()).toBe('not for store-front');

		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: REF } });
		await page.waitForFunction(() => document.querySelector('textarea')?.value === 'read this');
		expect(await page.getByText('sending once uploaded…').count()).toBe(0);
		await Bun.sleep(200);
		expect(received.slice(before).some((entry) => entry.message.type === 'utterance')).toBe(false);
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

	const fieldOf = (page: Page) => page.getByRole('textbox', { name: 'Type a message' });

	it('"/" → the session\'s commands, then Chat\'s; typing narrows it; Enter fills it in', async () => {
		const { context, page } = await openWithCommands();
		const field = fieldOf(page);

		await field.fill('/');
		const menu = page.getByRole('listbox', { name: 'Commands' });
		await menu.waitFor({ timeout: 5000 });
		expect(await menu.getByRole('option').first().textContent()).toContain('/review');
		expect(await menu.getByText('Chat', { exact: true }).count()).toBe(1);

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

	it('/debug → a debug note saved and a line; /reload-plugins picked from the menu → the reload action', async () => {
		const { context, page } = await openWithCommands();
		const field = fieldOf(page);
		const before = received.length;

		await field.fill('/debug it asked twice');
		await field.press('Enter');
		await page.getByText('Debug note saved').waitFor({ timeout: 5000 });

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
				.some(
					(entry) =>
						entry.message.type === 'action' &&
						entry.message.action.type === 'save_debug_note' &&
						entry.message.action.text === 'it asked twice',
				),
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

	it('typed whole and sent: /model, /mode and /reload-plugins force run here, none reaches Claude', async () => {
		const { context, page } = await openWithCommands();
		const field = fieldOf(page);
		const before = received.length;
		const actions = () =>
			received
				.slice(before)
				.flatMap((entry) => (entry.message.type === 'action' ? [entry.message.action] : []));

		for (const text of ['/model opus', '/mode plan', '/reload-plugins force']) {
			await field.fill(text);
			await field.press('Enter');
			await page.waitForFunction(() => document.querySelector('textarea')?.value === '');
		}

		await waitUntil(() => actions().length >= 3);
		expect(actions()).toEqual([
			{ type: 'set_model', ref: REF, model: 'opus' },
			{ type: 'set_mode', ref: REF, mode: 'plan', by: 'page' },
			{ type: 'reload_session', ref: REF, kind: 'plugins', force: true },
		]);
		expect(received.slice(before).some((entry) => entry.message.type === 'utterance')).toBe(false);
		expect(await field.inputValue()).toBe('');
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

	it("the context meter: how full the session is, right of the box; Compact goes through Chat's confirm", async () => {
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

	// A phone signs in at its own link (/phone/<key>), which opens Voice OS; Chat's phone screens are
	// what /voice shows after it. getUserMedia is counted. The Esc that names the page's client goes up
	// a level, so the screen is put back after.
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
		// Under a test's own limit: a wait that fails names itself, and the browser lives on.
		context.setDefaultTimeout(8000);
		const page = await context.newPage();
		watchErrors(page);
		const response = await page.goto(`http://localhost:${gateway.port}/phone/${PHONE_KEY}`);
		expect(response?.status()).toBe(200);
		await page.goto(`http://localhost:${gateway.port}/voice`);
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

	it.each([
		['a phone', 390, 844],
		['an iPad', 1024, 1366],
	])(
		'Home on %s → Voice OS and Set up open from it, and Chat again from crew’s Home',
		async (name, width, height) => {
			const { context, page } = await openPhone();
			const top = page.locator('.mtop.home');
			const shot = (screen: string) =>
				process.env.SHOTS
					? page.screenshot({
							path: `${process.env.SHOTS}/${name.replace(/\W/g, '')}-${screen}.png`,
						})
					: undefined;

			await page.setViewportSize({ width, height });
			await top.waitFor({ timeout: 5000 });
			expect(await isNotWider(page)).toBe(true);
			await shot('home');

			await top.getByRole('button', { name: 'Voice OS' }).click();
			await page.locator('.os-brand, .os').first().waitFor({ timeout: 5000 });
			expect(await isNotWider(page)).toBe(true);
			await shot('os');
			await page.getByTitle('Home').click();
			await page.getByRole('main', { name: 'Home' }).waitFor({ timeout: 5000 });
			expect(await isNotWider(page)).toBe(true);
			await shot('launcher');
			await page.locator('.launch-choice', { hasText: 'Chat' }).click();
			await top.waitFor({ timeout: 8000 });

			await top.getByRole('button', { name: 'Set up' }).click();
			await page.waitForURL(/\/setup/);
			await page.waitForTimeout(500);
			expect(await isNotWider(page)).toBe(true);
			await shot('setup');
			await context.close();
		},
		30_000,
	);

	it('installed on an iPad: another address loaded in the app keeps the phone layout; a browser tab does not', async () => {
		const { context, page } = await openPhone();

		await page.setViewportSize({ width: 1024, height: 1366 });
		await page.goto(`http://localhost:${gateway.port}/voice/settings`);
		await page.locator('.vo:not(.phone)').waitFor({ timeout: 5000 });
		await page.addInitScript(() =>
			Object.defineProperty(navigator, 'standalone', { value: true, configurable: true }),
		);
		await page.goto(`http://localhost:${gateway.port}/voice/settings`);
		await page.locator('.vo.phone').waitFor({ timeout: 5000 });
		store.dispatch({ type: 'switch_view', view: { kind: 'active' } });
		await context.close();
	}, 20_000);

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

	it('the icon in the box: a sheet with the model, the permissions and the context; a mode picked there is taken, Esc leaves the session open', async () => {
		await ensureIdle(REF);
		store.dispatch({ type: 'session_model', ref: REF, model: 'claude-opus-5-5' });
		store.dispatch({ type: 'context_usage', ref: REF, used: 41_600, max: 200_000 });
		const { context, page } = await openPhone(onSession);

		await page.getByRole('button', { name: 'Model, permissions and context' }).click();
		const sheet = page.getByRole('dialog', { name: 'Session settings' });
		await sheet.waitFor({ timeout: 5000 });
		expect(await sheet.getByText('42k / 200k').count()).toBe(1);
		await sheet.getByRole('button', { name: 'Plan' }).click();
		await waitUntil(() => store.state.modes[REF]?.mode === 'plan');
		await sheet.getByRole('button', { name: 'Auto' }).click();
		await waitUntil(() => (store.state.modes[REF]?.mode ?? 'auto') === 'auto');
		expect(await isNotWider(page)).toBe(true);
		await page.keyboard.press('Escape');
		await sheet.waitFor({ state: 'detached', timeout: 5000 });
		expect(store.state.view).toMatchObject({ kind: 'session', ref: REF });
		store.dispatch({ type: 'conversation_reset', ref: REF });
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
		expect(new URL(page.url()).pathname).toStartWith('/voice');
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
		expect(new URL(page.url()).pathname).toStartWith('/voice');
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
		expect(new URL(page.url()).pathname).toStartWith('/voice');

		// ⋯ closed: the session holds its own entry again.
		await waitForHeldEntry(page);
		await page.goBack();
		await waitUntil(() => store.state.view.kind === 'active');
		expect(new URL(page.url()).pathname).toStartWith('/voice');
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

	it('Settings on a phone: one scroll of groups, no section menu, nothing sideways', async () => {
		const { context, page } = await openPhone({ kind: 'settings' });
		await page.getByRole('region', { name: 'Chat settings' }).waitFor({ timeout: 5000 });

		expect(await page.getByRole('navigation', { name: 'Settings sections' }).isVisible()).toBe(
			false,
		);
		expect(await isNotWider(page)).toBe(true);
		expect(await page.locator('.vs-mode').count()).toBe(0);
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

	it('Chat on a phone without the Soniox key: what dictation needs, said', async () => {
		store.dispatch({ type: 'setup', missing: ['/k/soniox.key'] });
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
			await page.goto(`http://localhost:${gateway.port}/voice`);
			await page
				.locator('.vo-notice', { hasText: 'Dictation needs a Soniox key' })
				.waitFor({ timeout: 5000 });
		} finally {
			store.dispatch({ type: 'setup', missing: [] });
			await context.close();
		}
	}, 20_000);

	it('dictation: the mic starts it, Done ends it — ptt_start, then ptt_stop; Discard sends ptt_cancel', async () => {
		await ensureIdle(REF);
		const { context, page, client } = await openPhone(onSession);

		await page.getByRole('button', { name: 'Dictate' }).click();
		await waitUntil(() => fromClient(client, 'ptt_start').length === 1);
		expect(fromClient(client, 'ptt_start')[0]?.message).not.toHaveProperty('dictation');
		await page.locator('.mbar.tall').waitFor({ timeout: 5000 });
		await Bun.sleep(400);
		await page.getByRole('button', { name: 'Done' }).click();
		await waitUntil(() => fromClient(client, 'ptt_stop').length === 1);

		await page.getByRole('button', { name: 'Dictate' }).click();
		await waitUntil(() => fromClient(client, 'ptt_start').length === 2);
		await page.getByRole('button', { name: 'Discard' }).click();
		await waitUntil(() => fromClient(client, 'ptt_cancel').length === 1);
		await page.getByRole('button', { name: 'Dictate' }).waitFor({ timeout: 5000 });
		await context.close();
	}, 20_000);

	it("a dictation's words → into the phone's box word for word, after what is typed, never sent", async () => {
		await ensureIdle(REF);
		const { context, page, client } = await openPhone(onSession);
		const field = page.getByRole('textbox', { name: 'Type a message' });
		const sentBefore = fromClient(client, 'utterance').length;

		gateway.send(client, { type: 'dictation_kept', text: 'Ship it, then  tell me' });
		await page.waitForFunction(
			() =>
				document.querySelector<HTMLTextAreaElement>('.phone-bar textarea')?.value ===
				'Ship it, then  tell me',
		);
		await field.fill('check the retries');
		gateway.send(client, { type: 'dictation_kept', text: 'and the backoff test' });
		await page.waitForFunction(
			() =>
				document.querySelector<HTMLTextAreaElement>('.phone-bar textarea')?.value ===
				'check the retries and the backoff test',
		);
		await Bun.sleep(200);
		expect(fromClient(client, 'utterance')).toHaveLength(sentBefore);
		await context.close();
	}, 20_000);

	it('a change to the machines not saved → the notice on the phone too', async () => {
		const { context, page } = await openPhone();
		store.dispatch({
			type: 'machine_notice',
			text: 'That change to your machines was not saved: disk full.',
		});
		await page
			.getByRole('alert')
			.filter({ hasText: 'was not saved: disk full.' })
			.waitFor({ timeout: 5000 });
		store.dispatch({ type: 'dismiss_machine_notice' });
		await page.locator('.machine-notice').waitFor({ state: 'detached', timeout: 5000 });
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

	it('⋯ with a sub-agent at work and another session asking: still only the session, tools, a new task, dev servers and where', async () => {
		const ASKER = 'checkout-api/main';
		await ensureIdle(REF);
		store.dispatch({ type: 'send', ref: REF, text: 'look around' });
		store.dispatch({
			type: 'subagent_started',
			ref: REF,
			taskId: 'ui-phone-t1',
			agentType: 'Explore',
			description: 'Find the retry code',
			isBackground: false,
		});
		store.dispatch({
			type: 'session_ask_requested',
			ref: ASKER,
			id: 'ui-phone-ask',
			kind: 'ask',
			session: REF,
			text: 'Which retry limit?',
			files: [],
		});
		await waitUntil(() => (store.state.sessions[REF]?.peerRuns.length ?? 0) > 0);
		const { context, page } = await openPhone(onSession);

		try {
			await page.getByRole('button', { name: 'More' }).click();
			const more = page.getByRole('region', { name: 'Session details' });
			await more.waitFor({ timeout: 5000 });
			const sections = await readSections(page, '.mpanel .scroll');

			expect(sections.filter((section) => section !== 'dev servers')).toEqual([
				'Session',
				'Tools',
				'New task',
				'Where',
			]);
			expect(await more.locator('[aria-label="sub-agents"]').count()).toBe(0);
			expect(await more.locator('[aria-label="asked by other sessions"]').count()).toBe(0);
		} finally {
			store.dispatch({
				type: 'session_fork_settled',
				ref: REF,
				id: 'ui-phone-ask',
				status: 'answered',
				answer: 'Five.',
				files: [],
				read: [],
			});
			store.dispatch({ type: 'subagent_ended', ref: REF, taskId: 'ui-phone-t1' });
			store.dispatch({ type: 'turn_ended', ref: REF, costUsd: 0, text: '' });
			store.dispatch({ type: 'turn_ended', ref: ASKER, costUsd: 0, text: 'Done.' });
			await context.close();
		}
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

	it('the mic asks for the microphone inside the tap itself, before anything waits (iOS), echo and noise cancelled', async () => {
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
			// (on the root), so between the two is the tap's own turn.
			window.addEventListener('click', () => (probe.__inPress = true), { capture: true });
			window.addEventListener('click', () => (probe.__inPress = false));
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
		await page.goto(`http://localhost:${gateway.port}/voice`);
		await page.waitForSelector('.vo.phone .mtop');
		store.dispatch({ type: 'switch_view', view: onSession });
		const mic = page.getByRole('button', { name: 'Dictate' });
		await mic.waitFor({ timeout: 5000 });
		await mic.click();
		await page.waitForFunction(
			() => (window as unknown as { __gumInPress: boolean[] }).__gumInPress.length > 0,
		);
		expect(
			await page.evaluate(() => (window as unknown as { __gumInPress: boolean[] }).__gumInPress),
		).toEqual([true]);
		// A phone is held in a room's noise, next to its own speaker: cancelling on.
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

		// Revoked: crew is asked to remove the phone.
		const removed = page.waitForRequest(
			(request) => request.method() === 'POST' && (request.postData() ?? '').includes('phones_rm'),
		);

		await section
			.locator('.phones .box-row')
			.last()
			.getByRole('button', { name: 'Revoke' })
			.click();
		await removed;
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
											task(6, 'working', 'Retry the declined cards'),
											{
												...task(3, 'done', 'Coupon field focus'),
												closed: '2026-12-01T11:00:00Z',
											},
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

	const startAgent = (ref: string, taskId: string, description: string) => {
		store.dispatch({
			type: 'subagent_started',
			ref,
			taskId,
			agentType: 'Explore',
			description,
			isBackground: false,
			toolUseId: `tu-${taskId}`,
		});
		store.dispatch({ type: 'subagent_step', ref, taskId, step: 'read src/cart.ts' });
		store.dispatch({
			type: 'subagent_item',
			ref,
			taskId,
			item: { kind: 'text', text: `${description}: under way.` },
		});
	};

	const BUSY = `${MAIN}#5`;

	it('a running sub-agent → "1" on the main row and on its task row, none elsewhere; the badge lists it, an entry opens its transcript, it goes when the agent ends', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: MAIN } });
		const { context, page } = await signIn();
		await page.locator('.ws-main .ws-row').waitFor({ timeout: 5000 });
		// A started worker begins with no sub-agents: these start after the page's own start.
		await waitUntil(() => store.state.sessions[MAIN]?.status === 'idle');
		startAgent(MAIN, 'ui-main-a', 'Map the cart');
		startAgent(BUSY, 'ui-task-a', 'Collect decline fixtures');
		const mainBadge = page.getByRole('button', { name: `1 agent running in ${MAIN}`, exact: true });
		const taskBadge = page.getByRole('button', { name: `1 agent running in ${BUSY}`, exact: true });

		await mainBadge.waitFor({ timeout: 5000 });
		expect(await mainBadge.innerText()).toBe('1');
		expect(await taskBadge.innerText()).toBe('1');
		expect(
			await page.locator(`.ws-rowwrap:has(.ws-row[data-ref="${DONE}"]) .ws-agents`).count(),
		).toBe(0);
		expect(await page.locator('.ws-side .ws-agents').count()).toBe(2);
		expect(await readSections(page, '.ws-side')).toEqual([
			'Tools',
			'Main session',
			'Tasks',
			'dev servers',
		]);

		// Esc closes the list and only the list.
		await mainBadge.click();
		const mainList = page.getByRole('dialog', { name: `1 agent running in ${MAIN}`, exact: true });
		await mainList.getByText('Map the cart').waitFor({ timeout: 5000 });
		await page.keyboard.press('Escape');
		await mainList.waitFor({ state: 'detached', timeout: 5000 });
		expect(store.state.view).toMatchObject({ kind: 'session', ref: MAIN });

		// The task's badge opens its list without opening the task; an outside press closes it.
		await taskBadge.click();
		const taskList = page.getByRole('dialog', { name: `1 agent running in ${BUSY}`, exact: true });
		await taskList.getByText('read src/cart.ts').waitFor({ timeout: 5000 });
		expect(await taskBadge.getAttribute('aria-expanded')).toBe('true');
		await page.mouse.click(200, 400);
		await taskList.waitFor({ state: 'detached', timeout: 5000 });

		await taskBadge.click();
		await taskList.getByRole('button', { name: /Collect decline fixtures/ }).click();
		await taskList.waitFor({ state: 'detached', timeout: 5000 });
		const transcript = page.getByRole('dialog', { name: 'sub-agent transcript' });
		await transcript.getByText('Collect decline fixtures: under way.').waitFor({ timeout: 5000 });
		expect(store.state.view).toMatchObject({ kind: 'session', ref: MAIN });
		await page.keyboard.press('Escape');
		await transcript.waitFor({ state: 'detached', timeout: 5000 });

		store.dispatch({ type: 'subagent_ended', ref: BUSY, taskId: 'ui-task-a' });
		await taskBadge.waitFor({ state: 'detached', timeout: 5000 });
		store.dispatch({ type: 'subagent_ended', ref: MAIN, taskId: 'ui-main-a' });
		await mainBadge.waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	}, 20_000);

	it('on a phone: a task row and ⋯ show the running count; a tap lists them in a sheet, an entry opens the transcript', async () => {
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
		await page.locator('.vo.phone .ph-tasks .ws-row').first().waitFor({ timeout: 5000 });
		await waitUntil(() => store.state.sessions[MAIN]?.status === 'idle');
		startAgent(BUSY, 'ui-phone-a', 'Trace the coupon path');
		startAgent(MAIN, 'ui-phone-m', 'Read the cart');
		startAgent(MAIN, 'ui-phone-n', 'Read the totals');
		const taskBadge = page.locator('.ph-tasks').getByRole('button', {
			name: `1 agent running in ${BUSY}`,
			exact: true,
		});

		await taskBadge.tap();
		const sheet = page.getByRole('dialog', { name: `1 agent running in ${BUSY}`, exact: true });
		await sheet.getByRole('button', { name: /Trace the coupon path/ }).tap();
		const transcript = page.getByRole('dialog', { name: 'sub-agent transcript' });
		await transcript.getByText('Trace the coupon path: under way.').waitFor({ timeout: 5000 });
		await page.keyboard.press('Escape');
		await transcript.waitFor({ state: 'detached', timeout: 5000 });

		await page.getByRole('button', { name: 'More' }).tap();
		const more = page.getByRole('region', { name: 'Session details' });
		const mainBadge = more.getByRole('button', {
			name: `2 agents running in ${MAIN}`,
			exact: true,
		});
		expect(await mainBadge.innerText()).toBe('2');
		await mainBadge.tap();
		await page
			.getByRole('dialog', { name: `2 agents running in ${MAIN}`, exact: true })
			.getByText('Read the totals')
			.waitFor({ timeout: 5000 });

		for (const [ref, taskId] of [
			[BUSY, 'ui-phone-a'],
			[MAIN, 'ui-phone-m'],
			[MAIN, 'ui-phone-n'],
		] as const) {
			store.dispatch({ type: 'subagent_ended', ref, taskId });
		}

		await mainBadge.waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	}, 20_000);

	const WORKING = `${MAIN}#6`;
	const CLOSED = `${MAIN}#3`;
	const rowWrap = (page: Page, ref: string) =>
		page.locator(`.ws-side .ws-taskwrap:has(.ws-row[data-ref="${ref}"])`);
	const readControls = (page: Page, ref: string) =>
		rowWrap(page, ref)
			.locator('.ws-rowact')
			.evaluateAll((buttons) => buttons.map((button) => button.getAttribute('data-action')));
	const isShown = (page: Page, ref: string) =>
		rowWrap(page, ref)
			.locator('.ws-rowacts')
			.evaluate((element) => getComputedStyle(element).display !== 'none');

	it('a task row: its controls show on hover, per status, left of a running agents badge that still opens its list; they hide again; a press never opens the task', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: MAIN } });
		const { context, page } = await signIn();
		await rowWrap(page, DONE).waitFor({ timeout: 5000 });
		await waitUntil(() => store.state.sessions[MAIN]?.status === 'idle');
		startAgent(BUSY, 'ui-hover-a', 'Find the cough samples');
		await rowWrap(page, BUSY).locator('.ws-agents').waitFor({ timeout: 5000 });

		expect(await readControls(page, BUSY)).toEqual(['start', 'hand', 'close']);
		expect(await readControls(page, WORKING)).toEqual(['stop', 'hand', 'close']);
		expect(await readControls(page, DONE)).toEqual(['hand', 'close']);
		expect(await isShown(page, BUSY)).toBe(false);
		await page.mouse.move(5, 5);
		const atRest = await rowWrap(page, BUSY).locator('.ws-row').boundingBox();
		const badgeAtRest = await rowWrap(page, BUSY).locator('.ws-agents').boundingBox();

		await rowWrap(page, BUSY).hover();
		expect(await isShown(page, BUSY)).toBe(true);
		expect(await isShown(page, DONE)).toBe(false);
		// With agents running: the controls left of the badge, the badge where it was, the row as tall.
		const acts = await rowWrap(page, BUSY).locator('.ws-rowacts').boundingBox();
		const badge = await rowWrap(page, BUSY).locator('.ws-agents').boundingBox();
		const box = await rowWrap(page, BUSY).locator('.ws-row').boundingBox();
		expect(acts && badge && acts.x + acts.width <= badge.x).toBe(true);
		expect(badge).toEqual(badgeAtRest);
		expect(box?.height).toBe(atRest?.height);
		expect(
			await rowWrap(page, BUSY)
				.locator('.ti')
				.evaluate((title) => title.scrollWidth > title.clientWidth),
		).toBe(true);
		// The badge still opens its list.
		await rowWrap(page, BUSY).locator('.ws-agents').click();
		await page
			.getByRole('dialog', { name: `1 agent running in ${BUSY}`, exact: true })
			.getByText('Find the cough samples')
			.waitFor({ timeout: 5000 });
		await page.keyboard.press('Escape');

		const before = listActions('task_start').length;
		await page.getByRole('button', { name: 'Start #5' }).click();
		await waitUntil(() => listActions('task_start').length > before);
		expect(listActions('task_start').at(-1)).toEqual({ type: 'task_start', ref: BUSY });
		expect(store.state.view).toMatchObject({ kind: 'session', ref: MAIN });
		// Held until the listing answers: a second press sends nothing.
		expect(await page.getByRole('button', { name: 'Start #5' }).isDisabled()).toBe(true);
		expect((await rowWrap(page, BUSY).locator('.ws-row').boundingBox())?.height).toBe(box?.height);

		await page.mouse.move(5, 5);
		expect(await isShown(page, BUSY)).toBe(false);

		await page.locator('.ws-tasks .ws-more').click();
		await rowWrap(page, CLOSED).hover();
		expect(await readControls(page, CLOSED)).toEqual(['reopen']);
		await page.getByRole('button', { name: 'Reopen #3' }).click();
		await waitUntil(() => listActions('task_reopen').at(-1)?.ref === CLOSED);

		expect(await readSections(page, '.ws-side')).toEqual([
			'Tools',
			'Main session',
			'Tasks',
			'dev servers',
		]);
		store.dispatch({ type: 'subagent_ended', ref: BUSY, taskId: 'ui-hover-a' });
		await context.close();
	}, 20_000);

	it('a task row: keyboard focus shows its controls; Hand over sends task_hand', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: MAIN } });
		const { context, page } = await signIn();
		await rowWrap(page, WORKING).waitFor({ timeout: 5000 });
		expect(await isShown(page, WORKING)).toBe(false);
		await rowWrap(page, WORKING).locator('.ws-row').focus();
		expect(await isShown(page, WORKING)).toBe(true);
		await page.keyboard.press('Tab');
		await page.keyboard.press('Tab');
		expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe(
			'Hand over to the main session #6',
		);
		const before = listActions('task_hand').length;
		await page.keyboard.press('Enter');
		await waitUntil(() => listActions('task_hand').length > before);
		expect(listActions('task_hand').at(-1)).toEqual({ type: 'task_hand', ref: WORKING });
		expect(store.state.view).toMatchObject({ kind: 'session', ref: MAIN });
		await context.close();
	}, 20_000);

	it('a task row: Close asks first, saying the branch is kept if unmerged; Keep it sends nothing, Close task closes', async () => {
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref: MAIN } });
		const { context, page } = await signIn();
		await rowWrap(page, DONE).hover();
		const before = listActions('task_close').length;
		await page.getByRole('button', { name: 'Close #4' }).click();
		const ask = page.getByRole('group', { name: 'Close the task?' });

		await ask.getByText(/its branch is kept if it isn't merged/).waitFor({ timeout: 5000 });
		await ask.getByRole('button', { name: 'Keep it' }).click();
		await ask.waitFor({ state: 'detached', timeout: 5000 });
		expect(listActions('task_close').length).toBe(before);

		await rowWrap(page, DONE).hover();
		await page.getByRole('button', { name: 'Close #4' }).click();
		await ask.getByRole('button', { name: 'Close task' }).click();
		await waitUntil(() => listActions('task_close').length > before);
		expect(listActions('task_close').at(-1)).toEqual({ type: 'task_close', ref: DONE });
		expect(store.state.view).toMatchObject({ kind: 'session', ref: MAIN });
		await context.close();
	}, 20_000);

	it('on a phone: a task row’s ⋯ opens a sheet of its actions; Close asks inside it, then closes', async () => {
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
		const more = page.locator('.ph-tasks').getByRole('button', { name: 'Actions for #6' });

		await more.tap();
		const sheet = page.getByRole('dialog', { name: 'Task #6' });
		expect(
			await sheet
				.locator('.ws-tasksheet-act')
				.evaluateAll((buttons) => buttons.map((button) => button.textContent)),
		).toEqual(['Stop', 'Hand over to the main session', 'Close']);
		expect(store.state.view).toMatchObject({ kind: 'session', ref: MAIN });

		const before = listActions('task_close').length;
		await sheet.getByRole('button', { name: 'Close', exact: true }).tap();
		await sheet.getByText(/its branch is kept if it isn't merged/).waitFor({ timeout: 5000 });
		expect(listActions('task_close').length).toBe(before);
		await sheet.getByRole('button', { name: 'Close task' }).tap();
		await waitUntil(() => listActions('task_close').length > before);
		expect(listActions('task_close').at(-1)).toEqual({ type: 'task_close', ref: WORKING });
		await sheet.waitFor({ state: 'detached', timeout: 5000 });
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

// Tests that change what every later test would read (the server itself, a session's activation),
// each on its own seeded server.
describe('on a fresh server', () => {
	useFreshServer('test');

	const signInFresh = async (): Promise<SignedInTab> => {
		const context = await browser.newContext({ permissions: ['microphone'] });
		const page = await context.newPage();
		watchErrors(page);
		await page.goto(h.server.loginUrl());
		await page.goto(h.server.url('/voice'));
		await page.waitForSelector('.vo-top');

		return { context, page };
	};

	it("crew's server stops under an open page → the banner says how to start it; it reconnects, gets a fresh snapshot, clicks reach the new server", async () => {
		const { store: fresh, gateway: first } = h.server;
		fresh.dispatch({ type: 'switch_view', view: { kind: 'active' } });
		const { context, page } = await signInFresh();
		const port = first.port;
		first.stop();
		const banner = page.locator('.conn', { hasText: "crew's server stopped" });
		await banner.waitFor({ timeout: 5000 });
		expect(await banner.innerText()).toContain('run crew in a terminal');

		fresh.dispatch({ type: 'rename_session', ref: API, name: 'retry backoff after restart' });
		const restarted = startPageServer({ store: fresh, port, remotes: ['vm1'] });

		try {
			await page.getByText('retry backoff after restart').first().waitFor({ timeout: 15_000 });
			await banner.waitFor({ state: 'detached', timeout: 5000 });
			await page.locator(`.ws-home-row[data-ref="${API}"] .ws-home-open`).click();
			await waitUntil(() =>
				restarted.received.some(
					(entry) => entry.message.type === 'action' && entry.message.action.type === 'switch_view',
				),
			);
		} finally {
			await context.close();
			restarted.stop();
		}
	}, 40_000);

	it('an inactive session → its history, no input box; Activate in its header starts it; Deactivate takes it back', async () => {
		const { store: fresh } = h.server;
		fresh.dispatch({ type: 'deactivate', ref: API });
		await waitUntil(() => !isActive(fresh.state, API));
		fresh.dispatch({ type: 'switch_view', view: { kind: 'session', ref: API } });
		const { context, page } = await signInFresh();
		const input = page.getByLabel('Type a message');
		await page.locator('.vo-head .m', { hasText: API }).waitFor({ timeout: 5000 });

		// Its history stays readable: inactive is browsable, only not driven.
		expect(await page.locator('.vo-stream .line').count()).toBeGreaterThan(0);
		expect(await input.count()).toBe(0);
		await page.locator('.vo-bar').getByText(`${API} isn't active`).waitFor({ timeout: 5000 });

		await page.locator('.vo-head').getByRole('button', { name: 'Activate', exact: true }).click();
		await waitUntil(() => isActive(fresh.state, API));
		await input.waitFor({ timeout: 5000 });

		await page.locator('.vo-head').getByRole('button', { name: 'Deactivate' }).click();
		await waitUntil(() => !isActive(fresh.state, API));
		await input.waitFor({ state: 'detached', timeout: 5000 });
		expect(fresh.state.sessions[API]?.status).toBe('stopped');
		await context.close();
	}, 20_000);
});
