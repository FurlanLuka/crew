// The Voice OS tab in a real browser: the real page and gateway, a store the test drives, and only
// the chat API between them (the tab never opens the page's WebSocket).
import { afterAll, afterEach, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { configureLog } from '../../src/log.js';
import { Store } from '../../src/state/store.js';
import { type PageServer, startPageServer } from './page-server.js';
import { API, FRONT, SIGNALS, seedVoiceOs } from './os-seed.js';

// A real browser, and one test restarts the server under it.
setDefaultTimeout(30_000);

let browser: Browser;
let server: PageServer;
const pageErrors: string[] = [];

const waitUntil = async (check: () => boolean, timeoutMs = 5000): Promise<void> => {
	const deadline = Date.now() + timeoutMs;

	while (!check()) {
		if (Date.now() > deadline) {
			throw new Error('condition not met in time');
		}

		await Bun.sleep(20);
	}
};

interface OpenTab {
	context: BrowserContext;
	page: Page;
	sockets: string[];
}

const open = async (
	path: string,
	viewport = { width: 1440, height: 900 },
	on: PageServer = server,
): Promise<OpenTab> => {
	const context = await browser.newContext({ viewport, reducedMotion: 'reduce' });
	const page = await context.newPage();
	const sockets: string[] = [];

	page.on('pageerror', (error) => pageErrors.push(error.message));
	page.on('websocket', (socket) => sockets.push(socket.url()));
	await page.goto(on.loginUrl());
	await page.goto(on.url(path));

	return { context, page, sockets };
};

const bigCard = (page: Page) => page.locator('section.os-main');

const titleOf = async (page: Page): Promise<string> =>
	(await bigCard(page).locator('h2').first().innerText()).trim();

beforeAll(async () => {
	configureLog({ quiet: true });
	server = startPageServer({ remotes: ['vm1'] });
	seedVoiceOs(server.store);
	server.store.dispatch({ type: 'set_onboarded', onboarded: true });
	browser = await chromium.launch();
});

afterEach(() => {
	expect(pageErrors.splice(0)).toEqual([]);
});

afterAll(async () => {
	await browser?.close();
	server?.stop();
});

describe('the tab', () => {
	it('Home offers Chat, Set up and Voice OS; Voice OS opens the tab, its wordmark goes Home', async () => {
		const { context, page } = await open('/');
		const choices = page.locator('.launch-choice b');

		await choices.first().waitFor({ timeout: 5000 });
		expect(await choices.allInnerTexts()).toEqual(['Chat', 'Set up', 'Voice OS']);

		await page.locator('.launch-choice', { hasText: 'Voice OS' }).click();
		await page.waitForURL((url) => url.pathname.startsWith('/os'));
		await bigCard(page).locator('h2').waitFor({ timeout: 5000 });

		await page.getByRole('button', { name: 'crew Voice OS' }).click();
		await page.waitForURL((url) => url.pathname === '/');
		await choices.first().waitFor({ timeout: 5000 });
		await context.close();
	});

	it('opens on the oldest thing that needs you, reads only the chat API, and never opens the WebSocket', async () => {
		const { context, page, sockets } = await open('/os');

		await waitUntil(() => page.url().endsWith(`/os/session/${FRONT}`));
		expect(await titleOf(page)).toBe(FRONT);
		expect(await page.getByRole('button', { name: /5 need you/ }).count()).toBe(1);
		expect(sockets).toEqual([]);
		await context.close();
	});
});

describe('the big card', () => {
	it('opening replaces it; the left keeps miniatures; Back and ⌘Z go back a step', async () => {
		const { context, page } = await open(`/os/session/${FRONT}`);

		await bigCard(page).locator('h2', { hasText: FRONT }).waitFor({ timeout: 5000 });
		expect(await page.getByRole('button', { name: /Back/ }).isDisabled()).toBe(true);

		await page.locator('.os-rail-lists').getByRole('button', { name: 'Sessions' }).click();
		await bigCard(page).locator('h2', { hasText: 'Sessions' }).waitFor({ timeout: 5000 });
		expect(page.url()).toEndWith('/os/sessions');

		const mini = page.getByRole('button', { name: `Go back to ${FRONT}` });

		await mini.waitFor({ timeout: 5000 });
		expect(await mini.innerText()).toContain('Needs you · permission');

		await bigCard(page)
			.locator(`[data-ref="${API}"]`)
			.getByRole('button', { name: 'Open' })
			.click();
		await bigCard(page).locator('h2', { hasText: API }).waitFor({ timeout: 5000 });
		expect(await page.locator('.os-mini').count()).toBe(2);
		expect(await page.locator('.os-mini-title').allInnerTexts()).toEqual(['Sessions', FRONT]);

		await page.getByRole('button', { name: /Back/ }).click();
		await bigCard(page).locator('h2', { hasText: 'Sessions' }).waitFor({ timeout: 5000 });

		await page.locator('body').click({ position: { x: 5, y: 600 } });
		await page.keyboard.press('ControlOrMeta+z');
		await bigCard(page).locator('h2', { hasText: FRONT }).waitFor({ timeout: 5000 });
		expect(await page.getByRole('button', { name: /Back/ }).isDisabled()).toBe(true);

		// A miniature brings its screen back: a step too.
		await page.locator('.os-rail-lists').getByRole('button', { name: 'All tasks' }).click();
		await bigCard(page).locator('h2', { hasText: 'All tasks' }).waitFor({ timeout: 5000 });
		await page.getByRole('button', { name: `Go back to ${FRONT}` }).click();
		await bigCard(page).locator('h2', { hasText: FRONT }).waitFor({ timeout: 5000 });
		await context.close();
	});

	it("a task opens from its workstream's Tasks card and links back to it", async () => {
		const { context, page } = await open(`/os/session/${FRONT}`);

		await page.getByRole('button', { name: /^Tasks/ }).click();
		const side = page.getByRole('complementary', { name: 'Tasks' });

		await side.getByRole('button', { name: /Checkout retry/ }).click();
		await bigCard(page).locator('h2', { hasText: 'Checkout retry' }).waitFor({ timeout: 5000 });
		expect(page.url()).toEndWith('/os/session/store-front/main%232');
		// The workstream's card stays beside the next screen.
		expect(await side.isVisible()).toBe(true);

		await bigCard(page)
			.getByRole('button', { name: `← ${FRONT}` })
			.click();
		await bigCard(page).locator('h2', { hasText: FRONT }).waitFor({ timeout: 5000 });
		await context.close();
	});
});

describe('side cards', () => {
	it('dev servers: a dead one offers Fix, which asks the session; logs open beside and go back', async () => {
		const { context, page } = await open(`/os/session/${SIGNALS}`);

		await page.getByRole('button', { name: 'Dev servers' }).click();
		const servers = page.getByRole('complementary', { name: 'Dev servers' });

		await servers.locator('[data-server="worker"]').waitFor({ timeout: 5000 });
		expect(await servers.locator('[data-server="worker"]').innerText()).toContain('died');

		await servers.getByRole('button', { name: 'Fix worker' }).click();
		await waitUntil(() => server.effects.includes('fix_dev'));

		await servers.getByRole('button', { name: 'ingest logs' }).click();
		const logs = page.getByRole('complementary', { name: 'ingest logs' });

		await logs.getByRole('log').waitFor({ timeout: 5000 });
		expect(await logs.getByRole('tab').allInnerTexts()).toEqual(['ingest', 'worker']);
		await logs.getByRole('button', { name: '← Dev servers' }).click();
		await servers.waitFor({ timeout: 5000 });
		await context.close();
	});

	it('tools run as a task; needs you lists what waits and opens it', async () => {
		const { context, page } = await open(`/os/session/${FRONT}`);

		await page.getByRole('button', { name: 'Tools', exact: true }).click();
		const tools = page.getByRole('complementary', { name: 'Tools' });

		await tools.getByText('Seed demo data').waitFor({ timeout: 5000 });
		const before = server.effects.filter((effect) => effect === 'crew_task').length;

		await tools
			.locator('.os-item', { hasText: 'Seed demo data' })
			.getByRole('button', { name: 'Run' })
			.click();
		await waitUntil(
			() => server.effects.filter((effect) => effect === 'crew_task').length > before,
		);

		await page.getByRole('button', { name: /need you/ }).click();
		const needs = page.getByRole('complementary', { name: 'Needs you' });

		await needs.getByRole('button', { name: /Approve the plan/ }).click();
		await bigCard(page).locator('h2', { hasText: API }).waitFor({ timeout: 5000 });
		expect(await needs.count()).toBe(0);
		await context.close();
	});

	it("an Agent call's line opens its sub-agent's transcript", async () => {
		const { context, page } = await open(`/os/session/${FRONT}`);

		await bigCard(page)
			.getByRole('button', { name: /Agent find every retryPayment caller/ })
			.click();
		const transcript = page.getByRole('complementary', { name: 'Transcript' });

		await transcript.getByText('Three callers').waitFor({ timeout: 5000 });
		await transcript.getByRole('button', { name: '← Sub-agents' }).click();
		await page.getByRole('complementary', { name: 'Sub-agents' }).waitFor({ timeout: 5000 });
		await context.close();
	});
});

describe('asks', () => {
	it('a plan approved from the card goes through the API, and the card follows the event', async () => {
		const { context, page } = await open(`/os/session/${API}`);
		const sheet = page.getByRole('region', { name: 'plan' });

		await sheet.waitFor({ timeout: 5000 });
		await sheet.getByRole('button', { name: 'Approve', exact: true }).click();
		await waitUntil(() => server.effects.includes('resolve_ask'));
		// The session's Claude takes the answer and closes the ask: the card hears it as an event.
		server.store.dispatch({ type: 'ask_closed', askId: 'ask-plan' });
		await sheet.waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	});

	it('an ask answered elsewhere first → its refusal said, the card gone', async () => {
		server.store.dispatch({
			type: 'ask_opened',
			ask: {
				id: 'ask-race',
				ref: API,
				at: Date.now(),
				kind: 'command',
				command: 'clear',
				text: '/clear',
			},
		});

		const { context, page } = await open(`/os/session/${API}`);
		const confirm = page.locator('.sheet', { hasText: 'Clear the conversation?' });

		await confirm.waitFor({ timeout: 5000 });
		await page.route('**/api/v1/asks/ask-race/answer', async (route) => {
			// Another device answers between this page's look and its click.
			server.store.dispatch({ type: 'answer_command', askId: 'ask-race', isApproved: false });
			await route.continue();
		});
		await confirm.getByRole('button', { name: 'Clear' }).click();
		await page.locator('.os-toast', { hasText: 'already answered' }).waitFor({ timeout: 5000 });
		await confirm.waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	});

	it('words sent from the box reach the session through the API', async () => {
		const { context, page } = await open(`/os/session/${SIGNALS}`);
		const box = page.getByRole('textbox', { name: /Message to/ });

		await box.fill('and the DST switch too');
		await box.press('Enter');
		await waitUntil(() =>
			JSON.stringify(server.store.state.sessions[SIGNALS]).includes('and the DST switch too'),
		);
		await page.waitForFunction(() => document.querySelector('textarea')?.value === '');
		expect(await page.getByRole('button', { name: /Talk to Voice OS/ }).isDisabled()).toBe(true);
		await context.close();
	});
});

describe('connection', () => {
	it('the stream drops → Reconnecting, and it clears once the server is back', async () => {
		const store = new Store();

		seedVoiceOs(store);

		const first = startPageServer({ store, remotes: ['vm1'] });
		const port = first.gateway.port;
		const { context, page } = await open(`/os/session/${FRONT}`, undefined, first);

		await bigCard(page).locator('h2', { hasText: FRONT }).waitFor({ timeout: 5000 });
		first.stop();
		await page.getByRole('status').filter({ hasText: 'Reconnecting' }).waitFor({ timeout: 8000 });
		// What it showed stays while it reconnects.
		expect(await titleOf(page)).toBe(FRONT);

		const second = startPageServer({ store, port, remotes: ['vm1'] });

		await page
			.getByRole('status')
			.filter({ hasText: 'Reconnecting' })
			.waitFor({ state: 'detached', timeout: 15_000 });
		await context.close();
		second.stop();
	});

	it('a machine out of reach says so on its session', async () => {
		const { context, page } = await open('/os/session/vm2:admin/main');

		await page
			.getByRole('status')
			.filter({ hasText: 'build-box is offline' })
			.waitFor({ timeout: 5000 });
		await context.close();
	});
});

describe('phone', () => {
	it('history is a strip above the card, side cards come from the bottom, logs take the screen', async () => {
		const { context, page } = await open(`/os/session/${FRONT}`, { width: 390, height: 844 });

		await bigCard(page).locator('h2', { hasText: FRONT }).waitFor({ timeout: 5000 });
		expect(await page.locator('.os.os-phone').count()).toBe(1);

		await page.getByRole('button', { name: 'Dev servers' }).click();
		const sheet = page.getByRole('dialog', { name: 'Dev servers' });

		await sheet.waitFor({ timeout: 5000 });
		await sheet.getByRole('button', { name: 'web logs' }).click();
		const logs = page.getByRole('dialog', { name: 'web logs' });

		await logs.waitFor({ timeout: 5000 });
		const box = await logs.boundingBox();

		expect(box?.width).toBe(390);
		await logs.getByRole('button', { name: 'Close web logs' }).click();
		await logs.waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	});
});
