// What every Voice OS tab UI test shares: one browser, this describe's own seeded page server and
// fake session server (h), a tab opened signed in, and the locators and waits the tests read with.
// registerHarness() sets up the browser and fails a test on any page error.
import { afterAll, afterEach, beforeAll, beforeEach, expect } from 'bun:test';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { configureLog } from '../../src/log.js';
import { Store } from '../../src/state/store.js';
import { type FakeGenui, startFakeGenui } from '../support/fake-genui.js';
import { type PageServer, startPageServer } from './page-server.js';
import { seedVoiceOs } from './os-seed.js';

export const h = {
	browser: null as unknown as Browser,
	server: null as unknown as PageServer,
	genui: null as unknown as FakeGenui,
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

export const startSeeded = (store = new Store(), port = 0, withKey = true): PageServer => {
	const started = startPageServer({
		store,
		port,
		remotes: ['vm1'],
		...(withKey ? { genui: { url: h.genui.url, token: h.genui.token } } : {}),
	});

	if (Object.keys(store.state.sessions).length === 0) {
		seedVoiceOs(store);
		store.dispatch({ type: 'set_onboarded', onboarded: true });
	}

	return started;
};

// This describe's own servers, seeded fresh (per test for the tests that change what they read).
export const useFreshServer = (each: 'describe' | 'test' = 'describe') => {
	const [before, after] = each === 'describe' ? [beforeAll, afterAll] : [beforeEach, afterEach];

	before(() => {
		h.genui = startFakeGenui();
		h.server = startSeeded();
	});
	after(() => {
		h.server.stop();
		h.genui.stop();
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

export const open = async (
	path: string,
	viewport = { width: 1440, height: 900 },
	on: PageServer = h.server,
	beforeLoad?: (page: Page) => Promise<unknown>,
): Promise<OpenTab> => {
	const context = await h.browser.newContext({ viewport, reducedMotion: 'reduce' });
	const page = await context.newPage();
	const sockets: string[] = [];

	page.on('pageerror', (error) => pageErrors.push(error.message));
	page.on('websocket', (socket) => sockets.push(socket.url()));
	await page.goto(on.loginUrl());
	await beforeLoad?.(page);
	await page.goto(on.url(path));

	return { context, page, sockets };
};

// Voice turned off in this browser before: the tab opens with it off (auto-voice.ts).
export const withVoiceOff = (page: Page) =>
	page.evaluate(() => localStorage.setItem('voiceos.os.voice', 'off'));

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

// The tab's generative-ui session, once it has one.
export const sessionIdOf = async (page: Page): Promise<string> => {
	await waitUntil(() => h.server.genuiSessions.length > 0);

	return (await page.evaluate(() => localStorage.getItem('voiceos.os.genui'))) ?? '';
};
