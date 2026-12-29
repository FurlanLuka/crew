// Chat when something stands in the way: crew's stream or the tab's own socket
// dropping, a second tab, a session refused, ended, newer than the page, slow, out of voice.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { Store } from '../../src/state/store.js';
import { FRONT, SIGNALS } from './os-seed.js';
import {
	blur,
	bigCard,
	h,
	open,
	railRow,
	registerHarness,
	sessionIdOf,
	sideCard,
	startSeeded,
	titleOf,
	useFreshServer,
	waitForTitle,
} from './voice-os-harness.js';

// A real browser, and one test restarts the server under it.
setDefaultTimeout(20_000);
registerHarness();

describe('connection', () => {
	useFreshServer();

	it("crew's stream drops → Reconnecting, and it clears once the server is back", async () => {
		const store = new Store();
		const first = startSeeded(store);
		const port = first.gateway.port;
		const { context, page } = await open(`/chat/session/${FRONT}`, undefined, first);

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

	it('the socket drops → Reconnecting, then the same screen again', async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`);

		await waitForTitle(page, FRONT);
		h.os.drop(await sessionIdOf(page));
		await page
			.getByRole('status')
			.filter({ hasText: 'Reconnecting to crew' })
			.waitFor({ timeout: 5000 });
		await page
			.getByRole('status')
			.filter({ hasText: 'Reconnecting to crew' })
			.waitFor({ state: 'detached', timeout: 10_000 });
		await waitForTitle(page, FRONT);
		await context.close();
	});

	it('a second tab takes the session over → the first says so and can take it back', async () => {
		const first = await open(`/chat/session/${FRONT}`);

		await waitForTitle(first.page, FRONT);
		const stored = await first.page.evaluate(() => localStorage.getItem('voiceos.os.session'));
		const second = await first.context.newPage();

		await second.goto(h.server.url(`/chat/session/${FRONT}`));
		await waitForTitle(second, FRONT);
		expect(await second.evaluate(() => localStorage.getItem('voiceos.os.session'))).toBe(stored);

		const notice = first.page.getByRole('status').filter({ hasText: 'open in another tab' });

		await notice.waitFor({ timeout: 5000 });
		await notice.getByRole('button', { name: 'Use it here' }).click();
		await notice.waitFor({ state: 'detached', timeout: 5000 });
		await first.context.close();
	});

	it("crew's server out of reach at first load → said, with how to start it", async () => {
		const { context, page } = await open('/chat', undefined, h.server, (tab) =>
			tab.route('**/api/v1/**', (route) => route.abort('connectionrefused')),
		);

		await page
			.getByRole('alert')
			.filter({ hasText: "Can't reach crew's server" })
			.waitFor({ timeout: 5000 });
		await context.close();
	});

	it('crew came back on another build → says so and offers Reload, never by itself', async () => {
		let version = 'one';
		const { context, page } = await open(`/chat/session/${FRONT}`, undefined, h.server, (tab) =>
			tab.route('**/api/v1/os', async (route) => {
				const response = await route.fetch();

				await route.fulfill({ response, json: { ...(await response.json()), version } });
			}),
		);
		const line = page.getByRole('status').filter({ hasText: 'crew was updated' });
		const readAgain = () => page.evaluate(() => window.dispatchEvent(new Event('focus')));

		await waitForTitle(page, FRONT);
		await Promise.all([page.waitForResponse('**/api/v1/os'), readAgain()]);
		expect(await line.count()).toBe(0);

		version = 'two';
		await readAgain();
		await line.waitFor({ timeout: 5000 });
		await line.getByRole('button', { name: 'Reload' }).click();
		await waitForTitle(page, FRONT);
		await line.waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	});

	it('a machine out of reach says so on its session', async () => {
		const { context, page } = await open('/chat/session/vm2:admin/main');

		await page
			.getByRole('status')
			.filter({ hasText: 'build-box is offline' })
			.waitFor({ timeout: 5000 });
		await context.close();
	});
});

describe('the session is refused, or goes', () => {
	useFreshServer('test');

	it('a pane whose reload fails → it keeps what it showed, marked as not refreshed', async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`);

		await waitForTitle(page, FRONT);
		await page.route('**/api/v1/sessions/**', (route) => route.abort('connectionrefused'));
		// Reconnecting loads every pane again.
		h.os.drop(await sessionIdOf(page));
		await page.locator('.os-stale', { hasText: "Couldn't refresh" }).waitFor({ timeout: 5000 });
		expect(await titleOf(page)).toBe(FRONT);
		await context.close();
	});

	it('a page older than crew itself → says so, with Reload', async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`);

		await waitForTitle(page, FRONT);
		h.os.outdate(await sessionIdOf(page));
		const line = page.getByRole('status').filter({ hasText: 'crew was updated' });

		await line.waitFor({ timeout: 8000 });
		expect(await line.getByRole('button', { name: 'Reload' }).count()).toBe(1);
		await context.close();
	});

	it('the session ended on purpose → its sentence, and Try again opens a new one', async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`);

		await waitForTitle(page, FRONT);
		h.os.end(await sessionIdOf(page), 'This workspace was closed for maintenance.');
		const line = page.getByRole('alert').filter({ hasText: 'closed for maintenance' });

		await line.waitFor({ timeout: 5000 });
		await line.getByRole('button', { name: 'Try again' }).click();
		await line.waitFor({ state: 'detached', timeout: 8000 });
		await context.close();
	});

	it('a new session refused → the server’s sentence, nothing retried until Try again', async () => {
		let isRefused = true;
		const { context, page } = await open(`/chat/session/${FRONT}`, undefined, h.server, (tab) =>
			tab.route('**/api/v1/os/sessions', (route) =>
				isRefused
					? route.fulfill({
							status: 403,
							json: { error: { code: 'FORBIDDEN', message: 'This browser may not open it.' } },
						})
					: route.continue(),
			),
		);
		const line = page.getByRole('alert').filter({ hasText: 'This browser may not open it' });

		await line.waitFor({ timeout: 8000 });
		expect(await line.innerText()).toContain("Chat can't open");

		isRefused = false;
		await line.getByRole('button', { name: 'Try again' }).click();
		await waitForTitle(page, FRONT);
		await context.close();
	});

	it('a session slow to open → said after a moment, gone once it is there', async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`, undefined, h.server, (tab) =>
			tab.route('**/api/v1/os/sessions', async (route) => {
				await Bun.sleep(2500);
				await route.continue();
			}),
		);
		const line = page.getByRole('alert').filter({ hasText: "Chat hasn't opened yet" });

		await line.waitFor({ timeout: 5000 });
		await waitForTitle(page, FRONT);
		await line.waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	});

	it('voice that cannot start → its sentence, the button marked', async () => {
		h.os.switches.isVoiceDown = true;
		const { context, page } = await open(`/chat/session/${SIGNALS}`);

		// Voice starts by itself as the tab opens.
		await waitForTitle(page, 'signals');
		await page
			.getByRole('alert')
			.filter({ hasText: "Voice couldn't start" })
			.waitFor({ timeout: 5000 });
		expect(await bigCard(page).locator('.os-voice').first().getAttribute('data-voice')).toBe(
			'error',
		);
		await context.close();
	});
});

describe('confirmations and final changes', () => {
	useFreshServer('test');

	const restartAsked = async (page: Parameters<typeof waitForTitle>[0]) => {
		await waitForTitle(page, 'signals');
		await bigCard(page).locator('.os-pane-btn', { hasText: 'Dev servers' }).click();
		await sideCard(page, 'Dev servers').getByRole('button', { name: 'Restart' }).click();
		const confirm = page.getByRole('alertdialog', { name: 'Confirm' });

		await confirm.getByText('Restart').waitFor({ timeout: 5000 });

		return confirm;
	};

	it('a restart waits for a yes; while it waits the sidebar’s lists are off; Cancel runs nothing', async () => {
		const { context, page } = await open(`/chat/session/${SIGNALS}`);
		const confirm = await restartAsked(page);
		const effects = h.server.effects.length;

		expect(
			await page.locator('.os-lists').getByRole('button', { name: 'Sessions' }).isDisabled(),
		).toBe(true);
		await confirm.getByRole('button', { name: 'Cancel' }).click();
		await confirm.waitFor({ state: 'detached', timeout: 5000 });
		expect(h.server.effects.length).toBe(effects);
		expect(
			await page.locator('.os-lists').getByRole('button', { name: 'Sessions' }).isDisabled(),
		).toBe(false);
		await context.close();
	});

	it('Setup clicked while a restart waits → it opens, and the question goes', async () => {
		const { context, page } = await open(`/chat/session/${SIGNALS}`);
		const confirm = await restartAsked(page);

		await railRow(page, 'Setup').click();
		await waitForTitle(page, 'Setup');
		await confirm.waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	});

	it('a restart done → ⌘Z says it is final instead of undoing it', async () => {
		const { context, page } = await open(`/chat/session/${SIGNALS}`);
		const confirm = await restartAsked(page);

		await confirm.getByRole('button', { name: 'Yes' }).click();
		await page.locator('.os-toast', { hasText: 'Restarting' }).waitFor({ timeout: 5000 });
		await blur(page);
		await page.keyboard.press('ControlOrMeta+z');
		await page
			.getByRole('status')
			.filter({ hasText: "can't be reversed" })
			.waitFor({ timeout: 5000 });
		expect(await sideCard(page, 'Dev servers').count()).toBe(1);
		await context.close();
	});
});
