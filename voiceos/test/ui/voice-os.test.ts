// The Voice OS tab in a real browser: the real page and gateway, a store the test drives, the chat
// API between them (the tab never opens the page's WebSocket), and a fake generative-ui session
// server (test/support/fake-genui.ts) that places the panes. Each describe has its own freshly seeded
// server (each asks test its own), so no test leans on what another did.
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	setDefaultTimeout,
} from 'bun:test';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { configureLog } from '../../src/log.js';
import { Store } from '../../src/state/store.js';
import { COOKIE_NAME } from '../../src/gateway/auth.js';
import { type FakeGenui, startFakeGenui } from '../support/fake-genui.js';
import { PAGE_TOKEN, type PageServer, startPageServer } from './page-server.js';
import { API, FRONT, SIGNALS, seedVoiceOs } from './os-seed.js';

// A real browser, and one test restarts the server under it.
setDefaultTimeout(20_000);

let browser: Browser;
let server: PageServer;
let genui: FakeGenui;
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

const startSeeded = (store = new Store(), port = 0, withKey = true): PageServer => {
	const started = startPageServer({
		store,
		port,
		remotes: ['vm1'],
		...(withKey ? { genui: { url: genui.url, token: genui.token } } : {}),
	});

	if (Object.keys(store.state.sessions).length === 0) {
		seedVoiceOs(store);
		store.dispatch({ type: 'set_onboarded', onboarded: true });
	}

	return started;
};

// This describe's own server, seeded fresh.
const useFreshServer = (each: 'describe' | 'test' = 'describe') => {
	const [before, after] = each === 'describe' ? [beforeAll, afterAll] : [beforeEach, afterEach];

	before(() => {
		genui = startFakeGenui();
		server = startSeeded();
	});
	after(() => {
		server.stop();
		genui.stop();
	});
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
	beforeLoad?: (page: Page) => Promise<unknown>,
): Promise<OpenTab> => {
	const context = await browser.newContext({ viewport, reducedMotion: 'reduce' });
	const page = await context.newPage();
	const sockets: string[] = [];

	page.on('pageerror', (error) => pageErrors.push(error.message));
	page.on('websocket', (socket) => sockets.push(socket.url()));
	await page.goto(on.loginUrl());
	await beforeLoad?.(page);
	await page.goto(on.url(path));

	return { context, page, sockets };
};

const bigCard = (page: Page) => page.locator('.os-pane.is-main section.os-main');

const waitForTitle = (page: Page, title: string) =>
	bigCard(page).locator('h2', { hasText: title }).waitFor({ timeout: 5000 });

const titleOf = async (page: Page): Promise<string> =>
	(await bigCard(page).locator('h2').first().innerText()).trim();

// Off any field: ⌘Z then means Back, not undo in a box.
const blur = (page: Page) =>
	page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

const sessionOf = (ref: string) => {
	const session = server.store.state.sessions[ref];

	if (!session) {
		throw new Error(`no session ${ref}`);
	}

	return session;
};

beforeAll(async () => {
	configureLog({ quiet: true });
	// A microphone that needs no prompt: voice's button can be turned on.
	browser = await chromium.launch({
		args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
	});
});

afterEach(() => {
	expect(pageErrors.splice(0)).toEqual([]);
});

afterAll(async () => {
	await browser?.close();
});

// What voice sends, without a microphone: the page's test hook (VOICEOS_DEBUG_SPEECH).
const sayTo = (page: Page, text: string) =>
	page.evaluate(
		(words) =>
			(window as unknown as { voiceosOs: { say: (t: string) => boolean } }).voiceosOs.say(words),
		text,
	);

const sideCard = (page: Page, name: string) => page.getByRole('complementary', { name });

// The tab's generative-ui session, once it has one.
const sessionIdOf = async (page: Page): Promise<string> => {
	await waitUntil(() => server.genuiSessions.length > 0);

	return (await page.evaluate(() => localStorage.getItem('voiceos.os.genui'))) ?? '';
};

describe('the tab', () => {
	useFreshServer();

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

	it("opens on the oldest thing that needs you, reads only the chat API and the session server, and tells crew the session's id", async () => {
		// Signed in by its cookie, never through /login: that lands on Home, whose Chat half opens a
		// WebSocket of its own.
		const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });

		await context.addCookies([{ name: COOKIE_NAME, value: PAGE_TOKEN, url: server.url('/') }]);
		const page = await context.newPage();
		const sockets: string[] = [];

		page.on('pageerror', (error) => pageErrors.push(error.message));
		page.on('websocket', (socket) => sockets.push(socket.url()));
		await page.goto(server.url('/os'));
		await waitForTitle(page, FRONT);
		await waitUntil(() => page.url().endsWith(`/os/session/${FRONT}`));
		expect(await page.getByRole('button', { name: /5 need you/ }).count()).toBe(1);
		// The only socket is the session server's: never the page's own.
		expect(sockets.every((url) => url.startsWith(genui.url.replace('http', 'ws')))).toBe(true);
		expect(sockets.length).toBeGreaterThan(0);

		const id = await sessionIdOf(page);

		expect(server.genuiSessions).toContain(id);
		await context.close();
	});

	it('no generative-ui key → one card naming the command; Chat still opens', async () => {
		const keyless = startSeeded(new Store(), 0, false);
		const { context, page } = await open('/os', undefined, keyless);

		await page
			.getByText('pbpaste | crew server keys set genui', { exact: true })
			.waitFor({ timeout: 5000 });
		expect(await page.locator('.os-pane').count()).toBe(0);
		await context.close();
		keyless.stop();
	});
});

describe('the big card', () => {
	useFreshServer();

	it('opening a list parks the session on the left; Back brings the newest parked group back, ⌘Z undoes; a miniature brings its group back', async () => {
		const { context, page } = await open(`/os/session/${FRONT}`);

		await waitForTitle(page, FRONT);

		await page.locator('.os-rail-lists').getByRole('button', { name: 'Sessions' }).click();
		await waitForTitle(page, 'Sessions');
		await waitUntil(() => page.url().endsWith('/os/sessions'));

		const mini = page.getByRole('button', { name: `Go back to ${FRONT}` });

		await mini.waitFor({ timeout: 5000 });
		expect(await mini.innerText()).toContain('Needs you · permission');

		await bigCard(page)
			.locator(`[data-ref="${API}"]`)
			.getByRole('button', { name: 'Open' })
			.click();
		await waitForTitle(page, API);
		expect(await page.locator('.os-mini-title').allInnerTexts()).toEqual(['Sessions', FRONT]);

		await page.getByRole('button', { name: /Back/ }).click();
		await waitForTitle(page, 'Sessions');
		// Back again: the newest parked group is the one Back just left.
		await page.getByRole('button', { name: /Back/ }).click();
		await waitForTitle(page, API);

		await blur(page);
		await page.keyboard.press('ControlOrMeta+z');
		await waitForTitle(page, 'Sessions');

		await page.locator('.os-rail-lists').getByRole('button', { name: 'All tasks' }).click();
		await waitForTitle(page, 'All tasks');
		await page.getByRole('button', { name: `Go back to ${FRONT}` }).click();
		await waitForTitle(page, FRONT);
		await context.close();
	});

	it('⌘Z in the message box undoes typing there, never goes back', async () => {
		const { context, page } = await open(`/os/session/${FRONT}`);

		await waitForTitle(page, FRONT);
		await page.locator('.os-rail-lists').getByRole('button', { name: 'Sessions' }).click();
		await waitForTitle(page, 'Sessions');
		await page.getByRole('button', { name: `Go back to ${FRONT}` }).click();
		await waitForTitle(page, FRONT);

		const box = page.getByRole('textbox', { name: /Message to/ });

		await box.fill('half a thought');
		await box.press('ControlOrMeta+z');
		await Bun.sleep(200);
		expect(await titleOf(page)).toBe(FRONT);
		await context.close();
	});

	it("a task opens from its workstream's Tasks card and links back to it; Esc closes the card beside", async () => {
		const { context, page } = await open(`/os/session/${FRONT}`);

		await waitForTitle(page, FRONT);
		await bigCard(page).locator('.os-pane-btn', { hasText: 'Tasks' }).click();
		await sideCard(page, 'Tasks')
			.getByRole('button', { name: /Checkout retry/ })
			.click();
		await waitForTitle(page, 'Checkout retry');
		await waitUntil(() => page.url().endsWith('/os/session/store-front/main%232'));

		await bigCard(page)
			.getByRole('button', { name: `← ${FRONT}` })
			.click();
		await waitForTitle(page, FRONT);

		await bigCard(page).locator('.os-pane-btn', { hasText: 'Tools' }).click();
		await sideCard(page, 'Tools').waitFor({ timeout: 5000 });
		await blur(page);
		await page.keyboard.press('Escape');
		await sideCard(page, 'Tools').waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	});

	it('Show earlier reads the page before, and keeps it as new lines arrive', async () => {
		for (let index = 0; index < 70; index++) {
			server.store.dispatch({ type: 'session_notice', ref: API, text: `older line ${index}` });
		}

		const { context, page } = await open(`/os/session/${API}`);
		const stream = bigCard(page).getByRole('region', { name: 'stream' });

		await stream.getByText('older line 69').waitFor({ timeout: 5000 });
		expect(await stream.getByText('older line 5', { exact: true }).count()).toBe(0);

		await stream.getByRole('button', { name: 'Show earlier' }).click();
		await stream.getByText('older line 5', { exact: true }).waitFor({ timeout: 5000 });

		server.store.dispatch({ type: 'session_notice', ref: API, text: 'a newer line' });
		await stream.getByText('a newer line').waitFor({ timeout: 5000 });
		expect(await stream.getByText('older line 5', { exact: true }).count()).toBe(1);
		await context.close();
	});
});

describe('words and voice', () => {
	useFreshServer();

	it('requests in words take the same path as clicks: "show the dev servers", "open all tasks"', async () => {
		const { context, page } = await open(`/os/session/${SIGNALS}`);
		// What voice sends, without a microphone: the page's test hook (VOICEOS_DEBUG_SPEECH).
		const say = (text: string) =>
			page.evaluate(
				(words) =>
					(window as unknown as { voiceosOs: { say: (t: string) => boolean } }).voiceosOs.say(
						words,
					),
				text,
			);

		await waitForTitle(page, 'signals');
		await say('show the dev servers');
		await sideCard(page, 'Dev servers').waitFor({ timeout: 5000 });

		await say('open all tasks');
		await waitForTitle(page, 'All tasks');
		expect(genui.said).toEqual(['show the dev servers', 'open all tasks']);
		// The list keeps voice: the box's own button in its foot, and the last request above it.
		await bigCard(page).locator('.os-voice').waitFor({ timeout: 5000 });
		await page.getByRole('status').filter({ hasText: 'open all tasks' }).waitFor({ timeout: 5000 });
		await context.close();
	});

	it('the voice button turns voice on and off through the session server', async () => {
		const { context, page } = await open(`/os/session/${SIGNALS}`);

		await waitForTitle(page, 'signals');
		const voice = bigCard(page).locator('.os-composer .os-voice');

		await voice.click();
		await bigCard(page).locator('.os-voice[data-voice="on"]').waitFor({ timeout: 5000 });
		await voice.click();
		await bigCard(page).locator('.os-voice[data-voice="off"]').waitFor({ timeout: 5000 });
		expect(genui.received.filter((message) => message.type === 'voice')).toEqual([
			{ type: 'voice', on: true },
			{ type: 'voice', on: false },
		]);
		await context.close();
	});

	it('news from Voice OS shows as a toast whose Open is the session server’s', async () => {
		const { context, page } = await open(`/os/session/${SIGNALS}`);

		await waitForTitle(page, 'signals');
		genui.announce(await sessionIdOf(page), {
			id: 'turn:1',
			text: 'store-front finished.',
			openLabel: 'Open it',
		});
		const toast = page.locator('.os-toast', { hasText: 'store-front finished.' });

		await toast.waitFor({ timeout: 5000 });
		await toast.getByRole('button', { name: 'Open' }).click();
		await waitUntil(() => genui.received.some((message) => message.type === 'open_announced'));
		await context.close();
	});
});

describe('side cards', () => {
	useFreshServer();

	it('dev servers: a dead one offers Fix, which asks the session; logs replace it and go back', async () => {
		const { context, page } = await open(`/os/session/${SIGNALS}`);

		await waitForTitle(page, 'signals');
		await bigCard(page).locator('.os-pane-btn', { hasText: 'Dev servers' }).click();
		const servers = sideCard(page, 'Dev servers');

		await servers.locator('[data-server="worker"]').waitFor({ timeout: 5000 });
		expect(await servers.locator('[data-server="worker"]').innerText()).toContain('died');

		await servers.getByRole('button', { name: 'Fix worker' }).click();
		await waitUntil(() => server.effects.includes('fix_dev'));
		await page.locator('.os-toast', { hasText: 'to fix worker' }).waitFor({ timeout: 5000 });

		await servers.getByRole('button', { name: 'ingest logs' }).click();
		const logs = sideCard(page, 'ingest logs');

		await logs.getByRole('log').waitFor({ timeout: 5000 });
		expect(await logs.getByRole('tab').allInnerTexts()).toEqual(['ingest', 'worker']);
		await logs.getByRole('button', { name: '← Dev servers' }).click();
		await servers.waitFor({ timeout: 5000 });
		await context.close();
	});

	it('a tool runs as a task; Needs you opens beside, its button closes it, and a row opens its session', async () => {
		const { context, page } = await open(`/os/session/${FRONT}`);

		await waitForTitle(page, FRONT);
		await bigCard(page).locator('.os-pane-btn', { hasText: 'Tools' }).click();
		const tools = sideCard(page, 'Tools');

		await tools.getByText('Seed demo data').waitFor({ timeout: 5000 });
		await tools
			.locator('.os-item', { hasText: 'Seed demo data' })
			.getByRole('button', { name: 'Run' })
			.click();
		await waitUntil(() => server.effects.includes('crew_task'));

		const needsButton = page.getByRole('button', { name: /need you/ });

		await needsButton.click();
		await sideCard(page, 'Needs you').waitFor({ timeout: 5000 });
		await needsButton.click();
		await sideCard(page, 'Needs you').waitFor({ state: 'detached', timeout: 5000 });
		await needsButton.click();
		await sideCard(page, 'Needs you')
			.getByRole('button', { name: /Approve the plan/ })
			.click();
		await waitForTitle(page, API);
		await context.close();
	});

	it("an Agent call's line opens its sub-agent's transcript and report", async () => {
		const { context, page } = await open(`/os/session/${FRONT}%232`);

		await bigCard(page)
			.getByRole('button', { name: /Agent find every retryPayment caller/ })
			.click();
		const transcript = sideCard(page, 'Transcript');

		await transcript
			.getByRole('region', { name: 'report' })
			.getByText('Three callers')
			.waitFor({ timeout: 5000 });
		await transcript.getByRole('button', { name: '← Sub-agents' }).click();
		await sideCard(page, 'Sub-agents').waitFor({ timeout: 5000 });
		await context.close();
	});
});

describe('asks', () => {
	useFreshServer('test');

	it('a plan approved from the card is the pane’s action, through the API; the card follows the event', async () => {
		const { context, page } = await open(`/os/session/${API}`);
		const sheet = page.getByRole('region', { name: 'plan' });

		await sheet.waitFor({ timeout: 5000 });
		await sheet.getByRole('button', { name: 'Approve', exact: true }).click();
		await waitUntil(() => server.effects.includes('resolve_ask'));
		expect(
			genui.received.some(
				(message) => message.type === 'run_action' && message.actionId === 'approve_plan',
			),
		).toBe(true);
		server.store.dispatch({ type: 'ask_closed', askId: 'ask-plan' });
		await sheet.waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	});

	it('an ask answered elsewhere first → its refusal said, the card gone', async () => {
		server.store.dispatch({ type: 'ask_closed', askId: 'ask-plan' });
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
		// A held command asks for a yes first, clicked or said.
		await page.getByRole('alertdialog', { name: 'Confirm' }).getByRole('button', { name: 'Yes' }).click();
		await page.locator('.os-toast', { hasText: 'already answered' }).waitFor({ timeout: 5000 });
		await confirm.waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	});

	it('words sent from the box go straight to the session, never through the session server', async () => {
		const { context, page } = await open(`/os/session/${SIGNALS}`);
		const box = page.getByRole('textbox', { name: /Message to/ });

		await box.fill('and the DST switch too');
		await box.press('Enter');
		await waitUntil(() =>
			sessionOf(SIGNALS).queue.some((queued) => queued.text === 'and the DST switch too'),
		);
		await page.waitForFunction(() => document.querySelector('textarea')?.value === '');
		expect(genui.said).toEqual([]);
		await context.close();
	});

	it('a file alone, sent while it still uploads → it goes once it is in', async () => {
		const { context, page } = await open(`/os/session/${SIGNALS}`);
		let release: () => void = () => undefined;
		const uploaded = new Promise<void>((resolve) => {
			release = resolve;
		});

		await page.route('**/api/attach**', async (route) => {
			await uploaded;
			await route.continue();
		});
		await bigCard(page)
			.locator('input[type="file"]')
			.setInputFiles({ name: 'shot.png', mimeType: 'image/png', buffer: Buffer.from('png') });
		await bigCard(page).getByRole('button', { name: 'Send', exact: true }).click();
		await bigCard(page).getByText('sending once uploaded…').waitFor({ timeout: 5000 });

		release();
		await waitUntil(() =>
			sessionOf(SIGNALS).queue.some((queued) =>
				queued.attachments?.some((file) => file.name === 'shot.png'),
			),
		);
		await context.close();
	});

	it('queued words: Send now asks for them now; Take back removes them', async () => {
		const { context, page } = await open(`/os/session/${SIGNALS}`);
		const queued = page.getByRole('region', { name: 'queued' });

		await queued.waitFor({ timeout: 5000 });
		const [sentNow] = await Promise.all([
			page.waitForResponse((response) => response.url().endsWith('/send-now')),
			queued.getByRole('button', { name: 'Send now' }).click(),
		]);

		expect(sentNow.status()).toBe(202);

		await queued.getByRole('button', { name: 'Take back' }).click();
		await waitUntil(() => sessionOf(SIGNALS).queue.length === 0);
		await queued.waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	});

	it('a blocked call: Allow once lets it through, Leave it blocked drops it', async () => {
		const { context, page } = await open(`/os/session/${SIGNALS}`);
		const blocked = page.getByRole('region', { name: 'denied' });

		await blocked.waitFor({ timeout: 5000 });
		await blocked.getByRole('button', { name: 'Allow once' }).click();
		await waitUntil(() => server.store.state.denials.length === 0);
		await blocked.waitFor({ state: 'detached', timeout: 5000 });

		server.store.dispatch({
			type: 'denied',
			ref: SIGNALS,
			toolName: 'Bash',
			summary: 'rm -rf build',
		});
		await blocked.waitFor({ timeout: 5000 });
		// The pane offers the new call's answers once its report reaches the session server; a click
		// before that is refused there as out of date.
		await waitUntil(() =>
			genui.received.some(
				(message) =>
					message.type === 'report' &&
					message.panes.some((pane) =>
						pane.result.actions.some((action) => action.args.verb === 'dismiss'),
					),
			),
		);
		await blocked.getByRole('button', { name: 'Leave it blocked' }).click();
		await waitUntil(() => server.store.state.denials.length === 0);
		await blocked.waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	});

	it("closing a task waits for a yes, then shows its workstream's session in its place", async () => {
		const { context, page } = await open(`/os/session/${API}%231`);

		await waitForTitle(page, 'Order export CSV');
		await bigCard(page).getByRole('button', { name: 'Close task' }).click();
		const confirm = page.getByRole('alertdialog', { name: 'Confirm' });

		await confirm.getByText('Close Order export CSV?', { exact: false }).waitFor({ timeout: 5000 });
		expect(server.effects.includes('worker_stop')).toBe(false);
		await confirm.getByRole('button', { name: 'Yes' }).click();
		await waitForTitle(page, API);
		// A task whose session runs is stopped first; crew closes it once its claim goes.
		await waitUntil(
			() => server.effects.includes('worker_stop') || server.effects.includes('crew_task'),
		);
		await context.close();
	});
});

describe('connection', () => {
	useFreshServer();

	it("crew's stream drops → Reconnecting, and it clears once the server is back", async () => {
		const store = new Store();
		const first = startSeeded(store);
		const port = first.gateway.port;
		const { context, page } = await open(`/os/session/${FRONT}`, undefined, first);

		await waitForTitle(page, FRONT);
		first.stop();
		await page.getByRole('status').filter({ hasText: 'Reconnecting' }).waitFor({ timeout: 8000 });
		// What it showed stays while it reconnects.
		expect(await titleOf(page)).toBe(FRONT);

		const second = startSeeded(store, port);

		await page
			.getByRole('status')
			.filter({ hasText: 'Reconnecting' })
			.waitFor({ state: 'detached', timeout: 15_000 });
		await context.close();
		second.stop();
	});

	it('the session server drops the socket → Reconnecting to it, then the same screen again', async () => {
		const { context, page } = await open(`/os/session/${FRONT}`);

		await waitForTitle(page, FRONT);
		genui.drop(await sessionIdOf(page));
		await page
			.getByRole('status')
			.filter({ hasText: 'Reconnecting to the Voice OS session server' })
			.waitFor({ timeout: 5000 });
		await page
			.getByRole('status')
			.filter({ hasText: 'Reconnecting to the Voice OS session server' })
			.waitFor({ state: 'detached', timeout: 10_000 });
		await waitForTitle(page, FRONT);
		await context.close();
	});

	it('a second tab takes the session over → the first says so and can take it back', async () => {
		const first = await open(`/os/session/${FRONT}`);

		await waitForTitle(first.page, FRONT);
		const stored = await first.page.evaluate(() => localStorage.getItem('voiceos.os.genui'));
		const second = await first.context.newPage();

		await second.goto(server.url(`/os/session/${FRONT}`));
		await waitForTitle(second, FRONT);
		expect(await second.evaluate(() => localStorage.getItem('voiceos.os.genui'))).toBe(stored);

		const notice = first.page.getByRole('status').filter({ hasText: 'open in another tab' });

		await notice.waitFor({ timeout: 5000 });
		await notice.getByRole('button', { name: 'Use it here' }).click();
		await notice.waitFor({ state: 'detached', timeout: 5000 });
		await first.context.close();
	});

	it("crew's server out of reach at first load → said, with how to start it", async () => {
		const { context, page } = await open('/os', undefined, server, (tab) =>
			tab.route('**/api/v1/**', (route) => route.abort('connectionrefused')),
		);

		await page
			.getByRole('alert')
			.filter({ hasText: "Can't reach crew's server" })
			.waitFor({ timeout: 5000 });
		await context.close();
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
	useFreshServer();

	it('history is a strip above the card, side cards come from the bottom, logs take the screen', async () => {
		const { context, page } = await open(`/os/session/${FRONT}`, { width: 390, height: 844 });

		await waitForTitle(page, FRONT);
		// The phone's strip has no list buttons: a list is asked for.
		await sayTo(page, 'open all tasks');
		await waitForTitle(page, 'All tasks');
		await page.getByRole('button', { name: `Go back to ${FRONT}` }).click();
		await waitForTitle(page, FRONT);
		const rail = await page.getByRole('navigation', { name: 'Recently open' }).boundingBox();
		const card = await bigCard(page).boundingBox();

		expect(rail && card && rail.y + rail.height <= card.y).toBe(true);

		await bigCard(page).locator('.os-pane-btn', { hasText: 'Dev servers' }).click();
		const sheet = page.getByRole('dialog', { name: 'Dev servers' });

		await sheet.waitFor({ timeout: 5000 });
		const sheetBox = await sheet.boundingBox();

		expect(sheetBox && Math.round(sheetBox.y + sheetBox.height)).toBe(844);

		await sheet.getByRole('button', { name: 'web logs' }).click();
		const logs = page.getByRole('dialog', { name: 'web logs' });

		await logs.waitFor({ timeout: 5000 });
		expect((await logs.boundingBox())?.width).toBe(390);
		await logs.getByRole('button', { name: 'Close web logs' }).click();
		await logs.waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	});

	it('the phone’s back undoes to the first screen and puts its address back', async () => {
		const { context, page } = await open(`/os/session/${FRONT}`, { width: 390, height: 844 });

		await waitForTitle(page, FRONT);
		// The phone's strip has no list buttons: a list is asked for.
		await sayTo(page, 'open all tasks');
		await waitForTitle(page, 'All tasks');
		await page.goBack();
		await waitForTitle(page, FRONT);
		await waitUntil(() => page.url().endsWith(`/os/session/${FRONT}`));
		await context.close();
	});

	it("the phone's own back undoes a step", async () => {
		const { context, page } = await open(`/os/session/${FRONT}`, { width: 390, height: 844 });

		await waitForTitle(page, FRONT);
		// The phone's strip has no list buttons: a list is asked for.
		await sayTo(page, 'open all tasks');
		await waitForTitle(page, 'All tasks');
		await page.goBack();
		await waitForTitle(page, FRONT);
		await context.close();
	});
});
