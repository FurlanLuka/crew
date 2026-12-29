// What every UI test of Chat shares: one browser, this describe's own seeded page server and
// scripted AI providers (h), a tab opened signed in, and the locators and waits the tests read with.
// registerHarness() sets up the browser and fails a test on any page error.
import { afterAll, afterEach, beforeAll, beforeEach, expect } from 'bun:test';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import type { Keys } from '../../src/config.js';
import { COOKIE_NAME } from '../../src/gateway/auth.js';
import { configureLog } from '../../src/log.js';
import { Store } from '../../src/state/store.js';
import { createScriptedOs, type ScriptedOs } from '../support/scripted-os.js';
import { createWorktree, PAGE_TOKEN, type PageServer, startPageServer } from './page-server.js';
import { seedVoiceOs } from './os-seed.js';

export const h = {
	browser: null as unknown as Browser,
	server: null as unknown as PageServer,
	os: null as unknown as ScriptedOs,
};

const pageErrors: string[] = [];

export const waitUntil = async (check: () => boolean, timeoutMs = 5000): Promise<void> => {
	const deadline = Date.now() + timeoutMs;

	while (!check()) {
		if (Date.now() > deadline) {
			throw new Error('condition not met in time');
		}

		await Bun.sleep(20);
	}
};

export const startSeeded = (store = new Store(), port = 0): PageServer => {
	const started = startPageServer({
		store,
		port,
		remotes: ['vm1'],
		os: h.os.os,
	});

	if (Object.keys(store.state.sessions).length === 0) {
		seedVoiceOs(store);
		store.dispatch({ type: 'set_first_run', firstRun: 'done' });
	}

	return started;
};

// This describe's own servers, seeded fresh (per test for the tests that change what they read).
export const useFreshServer = (each: 'describe' | 'test' = 'describe', keys?: Keys) => {
	const [before, after] = each === 'describe' ? [beforeAll, afterAll] : [beforeEach, afterEach];

	before(() => {
		h.os = createScriptedOs(keys ? { keys } : {});
		h.server = startSeeded();
	});
	after(async () => {
		await h.os.stop();
		h.server.stop();
	});
};

// A Mac crew was just installed on: Crew alone, and a first run nobody began.
export const startEmpty = (store = new Store()): PageServer => {
	if (Object.keys(store.state.sessions).length === 0) {
		store.dispatch({ type: 'worktrees', worktrees: [createWorktree('setup', true)] });
		store.dispatch({ type: 'session_started', ref: 'setup' });
	}

	return startPageServer({ store, seed: 'empty', runMs: 600, os: h.os.os });
};

export const useEmptyServer = (keys?: Keys) => {
	beforeEach(() => {
		h.os = createScriptedOs(keys ? { keys } : {});
		h.server = startEmpty();
	});
	afterEach(async () => {
		await h.os.stop();
		h.server.stop();
	});
};

export const registerHarness = () => {
	beforeAll(async () => {
		configureLog({ quiet: true });
		// A microphone that needs no prompt: voice's button can be turned on.
		h.browser = await chromium.launch({
			args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
		});
	});

	afterEach(() => {
		expect(pageErrors.splice(0)).toEqual([]);
	});

	afterAll(async () => {
		await h.browser?.close();
	});
};

interface OpenTab {
	context: BrowserContext;
	page: Page;
	sockets: string[];
}

// The sidebar: the active sessions, always in the same order.
export const railOf = (page: Page) => page.getByRole('navigation', { name: 'Active sessions' });

export const railRow = (page: Page, name: string) =>
	railOf(page).locator('.os-rail-row', { has: page.getByText(name, { exact: true }) });

// A session with its tasks.
export const railSession = (page: Page, name: string) =>
	railOf(page).locator('.os-rail-session', { has: page.getByText(name, { exact: true }) });

export const open = async (
	path: string,
	viewport = { width: 1440, height: 900 },
	on: PageServer = h.server,
	beforeLoad?: (page: Page) => Promise<unknown>,
): Promise<OpenTab> => {
	const context = await h.browser.newContext({ viewport, reducedMotion: 'reduce' });
	// Under a test's own limit: a wait that fails names itself, and the browser lives on.
	context.setDefaultTimeout(8000);
	const page = await context.newPage();
	const sockets: string[] = [];

	page.on('pageerror', (error) => pageErrors.push(error.message));
	page.on('websocket', (socket) => sockets.push(socket.url()));
	await context.addCookies([{ name: COOKIE_NAME, value: PAGE_TOKEN, url: on.url('/') }]);

	if (beforeLoad) {
		// On the page's origin with no page open, so what it sets is there before Chat is.
		await page.goto(on.url('/api/v1/os'));
		await beforeLoad(page);
	}

	await page.goto(on.url(path));

	return { context, page, sockets };
};

// Voice turned off in this browser before: the tab opens with it off (auto-voice.ts).
export const withVoiceOff = (page: Page) =>
	page.evaluate(() => localStorage.setItem('voiceos.os.voice', 'off'));

// Words a test types for voice: with voice on they go to the voice service, not straight to a decision.
export const openQuiet = (path: string, viewport?: { width: number; height: number }) =>
	open(path, viewport, h.server, withVoiceOff);

// Voice on by its button, once it listens: h.os.speak needs an open line.
export const turnVoiceOn = async (page: Page) => {
	await bigCard(page).locator('.os-voice').click();
	await bigCard(page).locator('.os-voice[data-voice="on"]').waitFor({ timeout: 5000 });
};

export const watchPageErrors = (page: Page) =>
	page.on('pageerror', (error) => pageErrors.push(error.message));

export const bigCard = (page: Page) => page.locator('.os-pane.is-main section.os-main');

export const waitForTitle = (page: Page, title: string) =>
	bigCard(page).locator('h2', { hasText: title }).waitFor({ timeout: 5000 });

export const titleOf = async (page: Page): Promise<string> =>
	(await bigCard(page).locator('h2').first().innerText()).trim();

// Off any field: ⌘Z then means undo the screen, not the words in a box.
export const blur = (page: Page) =>
	page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

export const sessionOf = (ref: string) => {
	const session = h.server.store.state.sessions[ref];

	if (!session) {
		throw new Error(`no session ${ref}`);
	}

	return session;
};

// What voice sends, without a microphone: the page's test hook (VOICEOS_DEBUG_SPEECH).
export const sayTo = (page: Page, text: string) =>
	page.evaluate(
		(words) =>
			(window as unknown as { voiceosOs: { say: (t: string) => boolean } }).voiceosOs.say(words),
		text,
	);

export const sideCard = (page: Page, name: string) => page.getByRole('complementary', { name });

// The tab's session, once its page has said hello.
export const sessionIdOf = async (page: Page): Promise<string> => {
	await waitUntil(() => h.os.received.some((message) => message.type === 'hello'));

	return (await page.evaluate(() => localStorage.getItem('voiceos.os.session'))) ?? '';
};

// What overflows a window this wide, by its class: the page itself never scrolls sideways (Chat is
// fixed and clipped), so each part that scrolls or holds controls is measured. And the
// servers card, cut at its foot.
export const listOverflow = (page: Page): Promise<string[]> =>
	page.evaluate(() => {
		const parts = [
			...document.querySelectorAll(
				'.os-card, .os-pane, .os-list, .os-stream, .os-side-body, .os-body, .setup-row, .home-grid, .os:not(.os-phone) .os-rail-list',
			),
		].filter((part) => part.scrollWidth > part.clientWidth + 1);
		const controls = [...document.querySelectorAll('button, input, select, textarea, code')].filter(
			(control) => {
				const { left, right, width } = control.getBoundingClientRect();
				// A strip that scrolls sideways by design (a phone's chips of sessions, a phone's head buttons, a log) holds what is off its edge.
				const isInStrip =
					control.closest('.os-phone .os-rail, .os-phone .os-head-actions, .seg, .log, pre') !==
					null;

				return width > 0 && !isInStrip && (left < -1 || right > window.innerWidth + 1);
			},
		);

		// A card that clips its corners must never be shorter than what it holds: that is cut, not scrolled.
		const cut = [...document.querySelectorAll('.srv-card')].filter(
			(card) => card.scrollHeight > card.clientHeight + 1,
		);

		return [...parts, ...controls, ...cut].map(
			(node) => `${node.tagName}.${node.className} ${(node.textContent ?? '').slice(0, 40)}`,
		);
	});
