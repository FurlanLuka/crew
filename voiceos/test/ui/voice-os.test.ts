// Chat in a real browser: the real page and gateway, a store the test drives, the chat
// API between them (the tab never opens the page's WebSocket), and crew's own sessions with
// scripted AI providers (test/support/scripted-os.ts). Here: the tab, the big card, words and
// voice, the side cards.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { COOKIE_NAME } from '../../src/gateway/auth.js';
import { TOOL } from '../../src/shared/os-tools.js';
import { createWorktree, PAGE_TOKEN } from './page-server.js';
import { API, FRONT, listAddedTask, SIGNALS } from './os-seed.js';
import {
	blur,
	bigCard,
	h,
	listOverflow,
	open,
	openQuiet,
	railOf,
	railRow,
	railSession,
	registerHarness,
	sayTo,
	sessionIdOf,
	sideCard,
	titleOf,
	turnVoiceOn,
	useFreshServer,
	waitForTitle,
	waitUntil,
	watchPageErrors,
} from './voice-os-harness.js';

// A real browser, and one test restarts the server under it.
setDefaultTimeout(20_000);
registerHarness();

describe('the tab', () => {
	useFreshServer();

	it('a fresh tab opens on Home, whatever needs you; reads only the chat API and its own socket', async () => {
		const { context, page, sockets } = await open('/');

		await waitForTitle(page, 'What you can do');
		await waitUntil(() => page.url().endsWith('/chat'));
		// Things need the developer, and still none of them opens on its own: Home lists them, so the
		// bar has no button for them.
		await sideCard(page, 'Now').getByRole('heading', { name: '5 things need you' }).waitFor();
		expect(await page.getByRole('button', { name: /5 need you/ }).count()).toBe(0);
		expect(await page.locator('.os-pane').count()).toBe(1);
		expect(await railOf(page).locator('[aria-current]').count()).toBe(0);
		expect(sockets.every((url) => url.includes('/ws/os/'))).toBe(true);
		expect(sockets.length).toBeGreaterThan(0);
		await context.close();
	});

	it('the wordmark opens Sessions, whose end leads to Home; the sidebar stays the same through it all', async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`);
		const rows = railOf(page).locator('.os-rail-title');

		await waitForTitle(page, FRONT);
		const listed = await rows.allInnerTexts();

		expect(listed.slice(0, 2)).toEqual(['Setup', FRONT]);
		await page.getByRole('button', { name: 'crew Chat' }).click();
		await waitForTitle(page, 'Sessions');
		await waitUntil(() => page.url().endsWith('/chat/sessions'));
		expect(await page.getByRole('button', { name: 'crew Chat' }).getAttribute('aria-current')).toBe(
			'page',
		);
		await bigCard(page).getByRole('button', { name: 'What you can do' }).click();
		await waitForTitle(page, 'What you can do');
		expect(await rows.allInnerTexts()).toEqual(listed);
		await waitUntil(() => page.url().endsWith('/chat'));

		await page.getByRole('button', { name: 'Ask Setup' }).click();
		await waitForTitle(page, 'Setup');
		expect(await rows.allInnerTexts()).toEqual(listed);

		// Back walks through Home too.
		await page.getByRole('button', { name: /Back/ }).first().click();
		await waitForTitle(page, 'What you can do');
		await context.close();
	});

	it('a deep link opens its session; a reload keeps what was on screen', async () => {
		const { context, page } = await open(`/chat/session/${API}`);

		await waitForTitle(page, API);
		await bigCard(page).locator('.os-pane-btn', { hasText: 'Dev servers' }).click();
		await sideCard(page, 'Dev servers').waitFor({ timeout: 5000 });
		await page.locator('.os-lists').getByRole('button', { name: 'All tasks' }).click();
		await waitForTitle(page, 'All tasks');
		await waitUntil(() => page.url().endsWith('/chat/tasks'));

		await page.reload();
		await waitForTitle(page, 'All tasks');
		expect(new URL(page.url()).pathname).toBe('/chat/tasks');
		await railRow(page, API).click();
		await waitForTitle(page, API);
		// As it was left.
		await sideCard(page, 'Dev servers').waitFor({ timeout: 5000 });
		await context.close();
	});

	it('closing the last card lands on Home, never an empty stage', async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`);

		await waitForTitle(page, FRONT);
		await h.os.closeAll(await sessionIdOf(page));
		await waitForTitle(page, 'What you can do');
		await waitUntil(() => page.url().endsWith('/chat'));
		expect(await page.locator(`.os-pane[data-tool="${TOOL.session}"]`).count()).toBe(0);
		await context.close();
	});
});

describe('the active set changes', () => {
	useFreshServer();

	it('one deactivated leaves the sidebar; activated again it comes back last', async () => {
		const { context, page } = await open(`/chat/session/${API}`);
		const rows = railOf(page).locator('.os-rail-title');
		const list = () => rows.allInnerTexts();
		const listed = ['Setup', API, 'signals/wrk1', 'admin/main', 'notes'];

		await waitForTitle(page, API);
		h.server.store.dispatch({ type: 'deactivate', ref: FRONT });
		await railRow(page, FRONT).waitFor({ state: 'detached', timeout: 5000 });
		expect(await list()).toEqual(listed);
		h.server.store.dispatch({ type: 'activate', ref: FRONT });
		await railRow(page, FRONT).waitFor({ timeout: 5000 });
		expect(await list()).toEqual([...listed, FRONT]);
		await context.close();
	});
});

describe('nothing active', () => {
	useFreshServer();

	it('the sidebar is Setup alone, and says what comes there', async () => {
		for (const ref of [...h.server.store.state.active]) {
			h.server.store.dispatch({ type: 'deactivate', ref });
		}

		const { context, page } = await open('/chat');

		await railOf(page).getByText('The sessions you activate stay here.').waitFor({ timeout: 5000 });
		expect(await railOf(page).locator('.os-rail-title').allInnerTexts()).toEqual(['Setup']);
		await context.close();
	});
});

describe('a long sidebar', () => {
	useFreshServer();

	it('more sessions than fit → the open one is scrolled to, the lists stay at the foot', async () => {
		for (let n = 0; n < 20; n += 1) {
			const ref = `chat/extra${n}`;

			h.server.store.dispatch({
				type: 'worktrees',
				worktrees: [
					...h.server.store.state.order.map((each) => createWorktree(each, each === 'setup')),
					{ ...createWorktree(ref), isChat: true },
				],
			});
			h.server.store.dispatch({ type: 'activate', ref });
		}

		const { context, page } = await open(`/chat/session/${encodeURIComponent('chat/extra19')}`);

		await railOf(page).locator('.os-rail-row[aria-current]').waitFor({ timeout: 5000 });
		const rail = await railOf(page).boundingBox();
		const row = await railOf(page).locator('.os-rail-row[aria-current]').boundingBox();
		const lists = await railOf(page).locator('.os-rail-lists').boundingBox();

		expect(rail && row && lists && row.y >= rail.y && row.y + row.height <= lists.y).toBe(true);
		expect(rail && lists && lists.y + lists.height <= rail.y + rail.height + 1).toBe(true);

		// Activated while it is open: its row comes at the end, after the card.
		await page.goto(h.server.url('/chat/session/crew%2Fmain'));
		await waitForTitle(page, 'crew/main');
		expect(await railRow(page, 'crew/main').count()).toBe(0);
		h.server.store.dispatch({ type: 'activate', ref: 'crew/main' });
		await railRow(page, 'crew/main').waitFor({ timeout: 5000 });
		const added = await railRow(page, 'crew/main').boundingBox();

		expect(added && lists && added.y + added.height <= lists.y).toBe(true);
		await context.close();
	});
});

describe('the big card', () => {
	useFreshServer();

	it('the sidebar → every active session in the order activated, Setup first; opening one marks it and moves nothing', async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`);
		const rows = railOf(page).locator('.os-rail-title');
		const current = railOf(page).locator('.os-rail-row[aria-current] .os-rail-title');

		await waitForTitle(page, FRONT);
		const listed = ['Setup', FRONT, API, 'signals/wrk1', 'admin/main', 'notes'];

		expect(await rows.allInnerTexts()).toEqual(listed);
		expect(await current.allInnerTexts()).toEqual([FRONT]);
		// Its state, then what it waits on.
		expect(await railRow(page, FRONT).locator('.os-rail-state').innerText()).toBe(
			'Needs you · permission · Run pnpm add @stripe/stripe-js?',
		);

		await railRow(page, 'signals/wrk1').click();
		await waitForTitle(page, 'signals');
		expect(await rows.allInnerTexts()).toEqual(listed);
		expect(await current.allInnerTexts()).toEqual(['signals/wrk1']);

		await railRow(page, 'Setup').click();
		await waitForTitle(page, 'Setup');
		expect(await rows.allInnerTexts()).toEqual(listed);
		expect(await current.allInnerTexts()).toEqual(['Setup']);
		await context.close();
	});

	it('two rows clicked one right after the other → the second opens, with nothing refused', async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`);

		await waitForTitle(page, FRONT);
		// In one go: the page still shows the first card when the second click is sent.
		await railOf(page).evaluate((rail) => {
			const rows = [...rail.querySelectorAll<HTMLElement>('.os-rail-row')];

			rows.find((row) => row.textContent?.includes('store-api'))?.click();
			rows.find((row) => row.textContent?.includes('signals/wrk1'))?.click();
		});
		await waitForTitle(page, 'signals');
		expect(await page.locator('.os-toast').count()).toBe(0);
		expect(await listOverflow(page)).toEqual([]);
		await context.close();
	});

	it('a task under its session opens in one click; those to start are counted until asked for', async () => {
		const { context, page } = await open(`/chat/session/${API}`);

		await waitForTitle(page, API);
		const unstarted = railSession(page, 'signals/wrk1');

		await unstarted.getByRole('button', { name: '1 to start in signals/wrk1' }).click();
		await unstarted.locator('.os-rail-task').waitFor({ timeout: 5000 });
		await unstarted.getByRole('button', { name: /^Hide/ }).click();
		await unstarted.locator('.os-rail-task').waitFor({ state: 'detached', timeout: 5000 });

		const tasks = railSession(page, FRONT).locator('.os-rail-task');
		const name = (await tasks.first().innerText()).trim();

		await tasks.first().click();
		await waitForTitle(page, name);
		expect(await tasks.first().getAttribute('aria-current')).toBe('page');
		await context.close();
	});

	it('a session opened again comes back with the card that was beside it', async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`);

		await waitForTitle(page, FRONT);
		await bigCard(page).locator('.os-pane-btn', { hasText: 'Dev servers' }).click();
		await sideCard(page, 'Dev servers').waitFor({ timeout: 5000 });
		await railRow(page, API).click();
		await waitForTitle(page, API);
		expect(await page.locator('.os-side').count()).toBe(0);
		await railRow(page, FRONT).click();
		await waitForTitle(page, FRONT);
		await sideCard(page, 'Dev servers').waitFor({ timeout: 5000 });
		await context.close();
	});

	it('on a tablet a side card takes the sidebar’s place; the lists stay in reach', async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`, { width: 1024, height: 768 });

		await waitForTitle(page, FRONT);
		await railOf(page).waitFor({ timeout: 5000 });
		await bigCard(page).locator('.os-pane-btn', { hasText: 'Dev servers' }).click();
		await railOf(page).waitFor({ state: 'detached', timeout: 5000 });
		await page.locator('.os-top').getByRole('button', { name: 'All tasks' }).waitFor();
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(1024);
		await page.keyboard.press('Escape');
		await railOf(page).waitFor({ timeout: 5000 });
		await context.close();
	});

	it('Back walks back what was open, each once; ⌘Z undoes', async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`);

		await waitForTitle(page, FRONT);
		await page.locator('.os-lists').getByRole('button', { name: 'Sessions' }).click();
		await waitForTitle(page, 'Sessions');
		await waitUntil(() => page.url().endsWith('/chat/sessions'));
		await bigCard(page)
			.locator(`[data-ref="${API}"]`)
			.getByRole('button', { name: 'Open' })
			.click();
		await waitForTitle(page, API);

		await page.getByRole('button', { name: /Back/ }).click();
		await waitForTitle(page, 'Sessions');
		// Back again: back past Sessions to where it started, never back to what Back just left.
		await page.getByRole('button', { name: /Back/ }).click();
		await waitForTitle(page, FRONT);
		expect(await page.getByRole('button', { name: /Back/ }).isDisabled()).toBe(true);

		await blur(page);
		await page.keyboard.press('ControlOrMeta+z');
		await waitForTitle(page, 'Sessions');
		await context.close();
	});

	it('a link to another session in a kept workspace → that session, not the one kept', async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`);

		await waitForTitle(page, FRONT);
		await page.goto(h.server.url(`/chat/session/${API}`));
		await waitForTitle(page, API);
		await waitUntil(() => page.url().endsWith(`/chat/session/${API}`));
		await context.close();
	});

	it('the tab looked at again → crew is told, so news goes to the tab looked at last', async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`);
		const seen = () => h.os.received.filter((message) => message.type === 'seen').length;

		await waitForTitle(page, FRONT);
		const before = seen();

		await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
		await waitUntil(() => seen() > before);
		await context.close();
	});

	it('⌘Z in the message box undoes typing there, never goes back', async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`);

		await waitForTitle(page, FRONT);
		await page.locator('.os-lists').getByRole('button', { name: 'Sessions' }).click();
		await waitForTitle(page, 'Sessions');
		await railRow(page, FRONT).click();
		await waitForTitle(page, FRONT);

		const box = page.getByRole('textbox', { name: /Message to/ });

		const undos = () => h.os.received.filter((message) => message.type === 'undo').length;
		const undosBefore = undos();

		await box.fill('half a thought');
		await box.press('ControlOrMeta+z');
		// A key typed after it lands: the ⌘Z before it has been handled too.
		await box.press('End');
		await box.press('x');
		await page.waitForFunction(() => document.querySelector('textarea')?.value.endsWith('x'));
		expect(undos()).toBe(undosBefore);
		expect(await titleOf(page)).toBe(FRONT);
		await context.close();
	});

	it("a task opens from its workstream's Tasks card and links back to it; Esc closes the card beside", async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`);

		await waitForTitle(page, FRONT);
		await bigCard(page).locator('.os-pane-btn', { hasText: 'Tasks' }).click();
		await sideCard(page, 'Tasks')
			.getByRole('button', { name: /^Checkout retry/ })
			.click();
		await waitForTitle(page, 'Checkout retry');
		await waitUntil(() => page.url().endsWith('/chat/session/store-front/main%232'));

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

	it('a task closes from the list it is in, asked first; a new one takes what it is about', async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`);
		const posted: unknown[] = [];

		page.on('request', (request) => {
			if (request.method() === 'POST' && /\/api\/v1\/tasks/.test(request.url())) {
				posted.push([new URL(request.url()).pathname, request.postDataJSON()]);
			}
		});
		await waitForTitle(page, FRONT);
		await bigCard(page).locator('.os-pane-btn', { hasText: 'Tasks' }).click();
		const tasks = sideCard(page, 'Tasks');

		await tasks.getByRole('button', { name: 'Close Checkout retry' }).click();
		const closing = sideCard(page, 'Close tasks');

		await closing.getByText(/Close task #2 Checkout retry\?/).waitFor({ timeout: 5000 });
		expect(posted).toEqual([]);
		await closing.getByRole('button', { name: 'Keep' }).click();

		await tasks.getByRole('button', { name: 'New task' }).click();
		await tasks.getByLabel('What should it do?').fill('Coupon copy');
		await tasks.getByLabel('What it is about').fill('Only the checkout page.');
		await tasks.getByLabel(/main session's context/).check();
		await tasks.getByRole('button', { name: 'Add task' }).click();
		await waitUntil(() => posted.length > 0);
		expect(posted).toEqual([
			[
				'/api/v1/tasks',
				{
					workstream: FRONT,
					title: 'Coupon copy',
					body: 'Only the checkout page.',
					forkMain: true,
				},
			],
		]);
		// Taken is not made: the words stay until crew lists it.
		await tasks.getByRole('button', { name: 'Adding…' }).waitFor({ timeout: 5000 });
		expect(await tasks.getByLabel('What it is about').inputValue()).toBe('Only the checkout page.');
		listAddedTask(h.server.store, 9, 'Coupon copy');
		// Added: the form is gone.
		await tasks.getByRole('button', { name: 'New task' }).waitFor({ timeout: 5000 });
		await context.close();
	});

	it('closed from All tasks: the row meant, though its number is elsewhere too', async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`);
		const closed: string[] = [];

		page.on('request', (request) => {
			if (request.url().endsWith('/close')) {
				closed.push(decodeURIComponent(new URL(request.url()).pathname));
			}
		});
		await waitForTitle(page, FRONT);
		await page.getByRole('button', { name: 'All tasks' }).first().click();
		await waitForTitle(page, 'All tasks');
		await bigCard(page).getByRole('button', { name: 'Close Checkout retry' }).click();
		const closing = sideCard(page, 'Close tasks');

		await closing.getByText(/Close task #2 Checkout retry\?/).waitFor({ timeout: 5000 });
		await closing.getByRole('button', { name: 'Close 1 task' }).click();
		await waitUntil(() => closed.length > 0);
		expect(closed).toEqual([`/api/v1/tasks/${FRONT}#2/close`]);
		await context.close();
	});

	it('a crashed session says why, in its card and in Needs you, and Restart starts it again', async () => {
		h.server.store.dispatch({
			type: 'worker_exited',
			ref: API,
			error: 'claude exited with code 1',
		});

		const { context, page } = await open(`/chat/session/${API}`);
		const crash = bigCard(page).getByRole('alert');

		await crash.getByText('claude exited with code 1').waitFor({ timeout: 5000 });
		await page.getByRole('button', { name: /need you/ }).click();
		await sideCard(page, 'Needs you')
			.getByText('Claude stopped: claude exited with code 1')
			.waitFor({ timeout: 5000 });
		await crash.getByRole('button', { name: 'Restart' }).click();
		await waitUntil(() => h.server.effects.includes('worker_start'));
		await crash.waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	});

	it('Show earlier reads the page before, and keeps it as new lines arrive', async () => {
		for (let index = 0; index < 70; index++) {
			h.server.store.dispatch({ type: 'session_notice', ref: API, text: `older line ${index}` });
		}

		const { context, page } = await open(`/chat/session/${API}`);
		const stream = bigCard(page).getByRole('region', { name: 'stream' });

		await stream.getByText('older line 69').waitFor({ timeout: 5000 });
		expect(await stream.getByText('older line 5', { exact: true }).count()).toBe(0);

		await stream.getByRole('button', { name: 'Show earlier' }).click();
		await stream.getByText('older line 5', { exact: true }).waitFor({ timeout: 5000 });

		h.server.store.dispatch({ type: 'session_notice', ref: API, text: 'a newer line' });
		await stream.getByText('a newer line').waitFor({ timeout: 5000 });
		expect(await stream.getByText('older line 5', { exact: true }).count()).toBe(1);
		await context.close();
	});
});

describe('a session’s color', () => {
	useFreshServer();

	it('a color picked in the head → the row and the head take it; any color; none', async () => {
		const { context, page } = await open(`/chat/session/${API}`);
		const colorOf = () => h.server.store.state.colors[API];
		const button = bigCard(page).getByRole('button', { name: 'Color', exact: true });
		const session = railSession(page, API);

		await waitForTitle(page, API);
		expect(await session.getAttribute('style')).toBeNull();
		await button.click();
		await page.getByRole('button', { name: 'Pink' }).click();
		await waitUntil(() => colorOf() === '#f07fb8');
		await railOf(page).locator('.os-rail-session[style*="#f07fb8"]').waitFor({ timeout: 5000 });
		expect(await bigCard(page).locator('.os-card-head.has-color').count()).toBe(1);

		await button.click();
		// As Safari's picker does: every step of a drag is said to be the last.
		const sent: string[] = [];

		page.on('request', (request) => {
			if (request.url().endsWith('/color')) {
				sent.push(request.postData() ?? '');
			}
		});
		await page.getByLabel('Custom…').evaluate((input: HTMLInputElement) => {
			// React keeps its own copy of the value: set past it, as the browser does.
			const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;

			for (const value of ['#111111', '#222222', '#336699']) {
				setValue?.call(input, value);
				input.dispatchEvent(new Event('input', { bubbles: true }));
				input.dispatchEvent(new Event('change', { bubbles: true }));
			}
		});
		await page.getByRole('button', { name: 'Use this color' }).waitFor({ timeout: 5000 });
		expect(sent).toEqual([]);
		await page.getByRole('button', { name: 'Use this color' }).click();
		await waitUntil(() => colorOf() === '#336699');
		await waitUntil(() => sent.length > 0);
		expect(sent).toEqual(['{"color":"#336699"}']);
		await railOf(page).locator('.os-rail-session[style*="#336699"]').waitFor({ timeout: 5000 });

		await button.click();
		await page.getByRole('button', { name: 'No color' }).click();
		await waitUntil(() => colorOf() === undefined);
		await railOf(page).locator('.os-rail-session[style*="#336699"]').waitFor({
			state: 'detached',
			timeout: 5000,
		});
		expect(await session.getAttribute('style')).toBeFalsy();
		expect(await bigCard(page).locator('.os-card-head.has-color').count()).toBe(0);
		await context.close();
	});

	it('a color picked and not used yet → sent when the menu is left, dropped by Escape, for a preset, or moved back', async () => {
		const { context, page } = await open(`/chat/session/${API}`);
		const colorOf = () => h.server.store.state.colors[API];
		const button = bigCard(page).getByRole('button', { name: 'Color', exact: true });
		const sent: string[] = [];
		const drag = (color: string) =>
			page.getByLabel('Custom…').evaluate((input: HTMLInputElement, value) => {
				Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
					input,
					value,
				);
				input.dispatchEvent(new Event('input', { bubbles: true }));
			}, color);

		await waitForTitle(page, API);
		page.on('request', (request) => {
			if (request.url().endsWith('/color')) {
				sent.push(request.postData() ?? '');
			}
		});
		await button.click();
		await drag('#336699');
		await bigCard(page).locator('.os-head-text').click();
		await waitUntil(() => colorOf() === '#336699');
		await railOf(page).locator('.os-rail-session[style*="#336699"]').waitFor({ timeout: 5000 });

		await button.click();
		await drag('#111111');
		await page.keyboard.press('Escape');
		await page.getByRole('region', { name: 'Color' }).waitFor({ state: 'detached', timeout: 5000 });
		await button.click();
		await drag('#222222');
		await drag('#336699');
		expect(await page.getByRole('button', { name: 'Use this color' }).count()).toBe(0);
		await bigCard(page).locator('.os-head-text').click();

		await button.click();
		await drag('#111111');
		await page.getByRole('button', { name: 'Teal' }).click();
		await waitUntil(() => colorOf() === '#3fc6c6');
		await railSession(page, API).and(page.locator('[style*="#3fc6c6"]')).waitFor({ timeout: 5000 });
		await waitUntil(() => sent.length > 1);
		expect(sent).toEqual(['{"color":"#336699"}', '{"color":"#3fc6c6"}']);
		expect(await button.evaluate((each) => each === document.activeElement)).toBe(true);
		await context.close();
	});

	it('a row clicked with a color picked and not used → the color is kept and the row opens', async () => {
		const { context, page } = await open(`/chat/session/${API}`);

		await waitForTitle(page, API);
		await bigCard(page).getByRole('button', { name: 'Color', exact: true }).click();
		await page.getByLabel('Custom…').fill('#446688');
		await railRow(page, 'signals/wrk1').click();
		await waitForTitle(page, 'signals');
		await waitUntil(() => h.server.store.state.colors[API] === '#446688');
		expect(await page.locator('.os-toast', { hasText: /changed/ }).count()).toBe(0);
		await context.close();
	});

	it('a color picked and not used → another button of the card works at once; tabbing out keeps it too', async () => {
		const { context, page } = await open(`/chat/session/${API}`);
		const colorOf = () => h.server.store.state.colors[API];
		const button = bigCard(page).getByRole('button', { name: 'Color', exact: true });

		await waitForTitle(page, API);
		await button.click();
		await page.getByLabel('Custom…').fill('#557799');
		await bigCard(page).locator('.os-pane-btn', { hasText: 'Dev servers' }).click();
		await sideCard(page, 'Dev servers').waitFor({ timeout: 5000 });
		await waitUntil(() => colorOf() === '#557799');

		await button.click();
		await page.getByLabel('Custom…').fill('#668899');
		await page.getByRole('button', { name: 'No color' }).focus();
		expect(colorOf()).toBe('#557799');
		await page.keyboard.press('Tab');
		await waitUntil(() => colorOf() === '#668899');
		await context.close();
	});

	it("a task's card → its workstream's color, with none of its own to pick", async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`);

		await waitForTitle(page, FRONT);
		await railSession(page, FRONT).locator('.os-rail-task').first().click();
		await waitForTitle(page, 'Checkout retry');
		expect(await bigCard(page).locator('.os-card-head.has-color').getAttribute('style')).toContain(
			'#a98bff',
		);
		expect(await bigCard(page).getByRole('button', { name: 'Color', exact: true }).count()).toBe(0);
		await context.close();
	});
});

describe('words and voice', () => {
	useFreshServer();

	const resultsSoFar = () => h.os.received.filter((each) => each.type === 'tool_result').length;

	// What the action did, and the card read again after it: until then the screen may still change.
	const untilReloaded = async (before: number) => {
		await waitUntil(() => resultsSoFar() >= before + 2);
		await Bun.sleep(300);
	};

	it('requests in words take the same path as clicks: "show the dev servers", "open all tasks"', async () => {
		const { context, page } = await openQuiet(`/chat/session/${SIGNALS}`);
		const say = (text: string) => sayTo(page, text);

		await waitForTitle(page, 'signals');
		await say('show the dev servers');
		await sideCard(page, 'Dev servers').waitFor({ timeout: 5000 });

		await say('open all tasks');
		await waitForTitle(page, 'All tasks');
		expect(h.os.said()).toEqual(['show the dev servers', 'open all tasks']);
		// The list keeps voice: the box's own button in its foot, and the last request above it.
		await bigCard(page).locator('.os-voice').waitFor({ timeout: 5000 });
		await page.getByRole('status').filter({ hasText: 'open all tasks' }).waitFor({ timeout: 5000 });
		await context.close();
	});

	it('"close task 3" alone closes it with no question; "go there" opens the session news came from', async () => {
		const { context, page } = await openQuiet(`/chat/session/${SIGNALS}`);

		await waitForTitle(page, 'signals');
		const before = resultsSoFar();

		await sayTo(page, 'close task 3');
		await waitUntil(() => h.server.effects.includes('crew_task'));
		await untilReloaded(before);
		await page
			.getByText(/Closed task #3/)
			.first()
			.waitFor({ timeout: 5000 });
		expect(await page.locator('.os-confirm').count()).toBe(0);
		expect(await sideCard(page, 'Close tasks').count()).toBe(0);

		h.os.announce({
			id: 'n1',
			text: 'The cart is fixed.',
			priority: 'normal',
			open: { tool: TOOL.session, args: { ref: FRONT } },
		});
		await sayTo(page, 'go there');
		await waitForTitle(page, FRONT);
		await context.close();
	});

	it("a dev server's page → a new tab; blocked by the browser → a line with its link", async () => {
		const { context, page } = await openQuiet(`/chat/session/${FRONT}`);

		await context.route('http://localhost:5173/**', (route) =>
			route.fulfill({ contentType: 'text/html', body: '<title>web</title>' }),
		);
		await waitForTitle(page, FRONT);
		const tab = context.waitForEvent('page');
		const before = resultsSoFar();

		await sayTo(page, 'open the web page');
		await (await tab).waitForURL('http://localhost:5173/');
		await untilReloaded(before);

		await page.evaluate(() => {
			window.open = () => null;
		});
		await sayTo(page, 'open the web page');
		const link = page.locator('.os-toasts').getByRole('link', { name: 'Open' });

		await link.waitFor({ timeout: 5000 });
		const tapped = context.waitForEvent('page');

		await link.click();
		await (await tapped).waitForURL('http://localhost:5173/');
		await context.close();
	});

	it("each turn reaches crew's log with its pick and what ran; a dictation's words never do", async () => {
		const { context, page } = await openQuiet(`/chat/session/${SIGNALS}`);
		const posted: Record<string, unknown>[] = [];
		const bodies: string[] = [];

		page.on('request', (request) => {
			if (request.url().endsWith('/api/v1/log/turn')) {
				bodies.push(request.postData() ?? '');
				posted.push(request.postDataJSON() as Record<string, unknown>);
			}
		});
		await waitForTitle(page, 'signals');
		await sayTo(page, 'show the dev servers');
		await sideCard(page, 'Dev servers').waitFor({ timeout: 5000 });
		// Other words end the turn before them.
		await sayTo(page, 'open all tasks');
		await waitUntil(() => posted.some((each) => each.heard === 'show the dev servers'));
		expect(posted.find((each) => each.heard === 'show the dev servers')).toEqual({
			heard: 'show the dev servers',
			via: 'typed',
			outcome: 'dev-servers',
			pick: expect.stringMatching(/\.servers$/),
			confidence: 1,
			pane: 'session',
			dictating: false,
		});

		await waitForTitle(page, 'All tasks');
		await page.goto(page.url().replace(/\/chat\/.*/, `/chat/session/${SIGNALS}`));
		await waitForTitle(page, 'signals');
		await turnVoiceOn(page);
		await h.os.speak('Dictation, the cart totals are wrong.');
		await bigCard(page).locator('.os-dictation').waitFor({ timeout: 5000 });
		await waitUntil(() => posted.some((each) => each.outcome === 'dictate'));
		expect(posted.find((each) => each.outcome === 'dictate')).toMatchObject({
			heardLength: 'Dictation, the cart totals are wrong.'.length,
			dictating: true,
		});
		expect(bodies.join('\n')).not.toContain('cart totals');
		await context.close();
	});

	it('the voice button turns voice off and on', async () => {
		// This describe's server heard the tabs before this one, whose last off can still come in.
		const before = h.os.received.length;
		const heardSince = (from: number) =>
			h.os.received.slice(from).filter((message) => message.type === 'voice');
		const { context, page } = await open(`/chat/session/${SIGNALS}`);

		await waitForTitle(page, 'signals');
		const voice = bigCard(page).locator('.os-composer .os-voice');

		// On by itself as the tab opened.
		await bigCard(page).locator('.os-voice[data-voice="on"]').waitFor({ timeout: 5000 });
		expect(heardSince(before).at(-1)).toEqual({ type: 'voice', on: true });
		const opened = h.os.received.length;

		await voice.click();
		await bigCard(page).locator('.os-voice[data-voice="off"]').waitFor({ timeout: 5000 });
		await voice.click();
		await bigCard(page).locator('.os-voice[data-voice="on"]').waitFor({ timeout: 5000 });
		expect(heardSince(opened)).toEqual([
			{ type: 'voice', on: false },
			{ type: 'voice', on: true },
		]);
		await context.close();
	});

	it('news from the server shows as a toast; its Open brings the session it names up', async () => {
		const { context, page } = await openQuiet(`/chat/session/${SIGNALS}`);

		await waitForTitle(page, 'signals');
		h.os.announce({
			id: 'turn:1',
			text: 'store-front finished.',
			priority: 'urgent',
			open: { tool: 'session', args: { ref: FRONT } },
		});
		const toast = page.locator('.os-toast', { hasText: 'store-front finished.' });

		await toast.waitFor({ timeout: 5000 });
		await toast.getByRole('button', { name: 'Open' }).click();
		await waitUntil(() => h.os.received.some((message) => message.type === 'open_announced'));
		await waitForTitle(page, FRONT);
		await context.close();
	});

	it("the last request's caption has its own room: the list above it ends clear, and so does a stream", async () => {
		const { context, page } = await open('/chat/tasks', { width: 1728, height: 700 });

		await waitForTitle(page, 'All tasks');
		h.os.sayTurn(await sessionIdOf(page), 'is checkout retry done', 'Checkout retry is done.');
		const caption = bigCard(page).locator('.os-turn');

		await caption.waitFor({ timeout: 5000 });
		const list = bigCard(page).locator('.os-list');

		await list.evaluate((element) => {
			element.scrollTop = element.scrollHeight;
		});
		const [listBox, captionBox, lastBox] = await Promise.all([
			list.boundingBox(),
			caption.boundingBox(),
			list.locator('> *').last().boundingBox(),
		]);

		expect(captionBox!.y - (listBox!.y + listBox!.height)).toBeGreaterThanOrEqual(8);
		expect(lastBox!.y + lastBox!.height).toBeLessThanOrEqual(captionBox!.y);

		await page.goto(h.server.url(`/chat/session/${FRONT}`));
		await waitForTitle(page, FRONT);
		h.os.sayTurn(await sessionIdOf(page), 'is checkout retry done', 'Checkout retry is done.');
		await caption.waitFor({ timeout: 5000 });
		const stream = bigCard(page).locator('.os-stream');
		const [streamBox, sessionCaption] = await Promise.all([
			stream.boundingBox(),
			caption.boundingBox(),
		]);

		expect(sessionCaption!.y).toBeGreaterThanOrEqual(streamBox!.y + streamBox!.height);
		// The stream follows its end as the caption takes room: its last line stays in view.
		await stream.evaluate(
			(element) =>
				new Promise<void>((resolve, reject) => {
					const ends = () =>
						element.lastElementChild!.getBoundingClientRect().bottom <=
						element.getBoundingClientRect().bottom;
					const started = Date.now();
					const look = () =>
						ends()
							? resolve()
							: Date.now() - started > 3000
								? reject(new Error('the stream end is hidden'))
								: requestAnimationFrame(look);

					look();
				}),
		);
		await context.close();
	});
});

describe('side cards', () => {
	useFreshServer();

	it('dev servers: a dead one offers Fix, which asks the session; logs replace it and go back', async () => {
		const { context, page } = await open(`/chat/session/${SIGNALS}`);

		await waitForTitle(page, 'signals');
		await bigCard(page).locator('.os-pane-btn', { hasText: 'Dev servers' }).click();
		const servers = sideCard(page, 'Dev servers');

		await servers.locator('[data-server="worker"]').waitFor({ timeout: 5000 });
		expect(await servers.locator('[data-server="worker"]').innerText()).toContain('died');

		await servers.getByRole('button', { name: 'Fix worker' }).click();
		await waitUntil(() => h.server.effects.includes('fix_dev'));
		await page.locator('.os-toast', { hasText: 'to fix worker' }).waitFor({ timeout: 5000 });

		await servers.getByRole('button', { name: 'ingest logs' }).click();
		const logs = sideCard(page, 'ingest logs');

		await logs.getByText('GET / 200 4 ms').waitFor({ timeout: 5000 });
		expect(await logs.getByRole('tab').allInnerTexts()).toEqual(['ingest', 'worker']);
		await logs.getByRole('button', { name: '← Dev servers' }).click();
		await servers.waitFor({ timeout: 5000 });
		await context.close();
	});

	it('Run clicked twice at once asks once and starts one task; once its turn is over, well inside the let-go, it runs again', async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`);
		let runs = 0;
		const tasksStarted = () => runs;

		page.on('request', (request) => {
			if (/\/api\/v1\/tools\/[^/]+\/run$/.test(request.url())) {
				runs += 1;
			}
		});
		await waitForTitle(page, FRONT);
		await bigCard(page).locator('.os-pane-btn', { hasText: 'Tools' }).click();
		const run = sideCard(page, 'Tools')
			.locator('.os-item', { hasText: 'Seed demo data' })
			.getByRole('button', { name: 'Run as a task' });

		await run.waitFor({ timeout: 5000 });
		const before = tasksStarted();
		const clickedAt = Date.now();

		const confirm = page.getByRole('alertdialog', { name: 'Confirm' });

		// Two clicks in one frame: React has not drawn the first one's hold yet.
		await run.evaluate((button: HTMLButtonElement) => {
			button.click();
			button.click();
		});
		await confirm.getByText('Run Seed demo data?').waitFor({ timeout: 5000 });
		await confirm.getByRole('button', { name: 'Yes' }).click();
		await waitUntil(() => tasksStarted() > before);
		await page.waitForFunction(
			() =>
				[...document.querySelectorAll<HTMLButtonElement>('.os-side button')].some(
					(button) => button.textContent === 'Run as a task' && !button.disabled,
				),
			undefined,
			{ timeout: 5500 },
		);
		// The turn's end let it go (use-turn-guard.ts), not the 6 s fallback.
		expect(Date.now() - clickedAt).toBeLessThan(5_800);
		expect(tasksStarted() - before).toBe(1);

		await run.click();
		await confirm.getByRole('button', { name: 'Yes' }).click();
		await waitUntil(() => tasksStarted() - before === 2);
		await context.close();
	});

	it("a tool: saved, run in the main session, deleted after a yes; a refused name keeps the form's words", async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`);
		const requests: string[] = [];

		page.on('request', (request) => {
			const { pathname } = new URL(request.url());

			if (pathname.startsWith('/api/v1/tools') && request.method() !== 'GET') {
				requests.push(`${request.method()} ${pathname} ${request.postData() ?? ''}`.trim());
			}
		});
		await waitForTitle(page, FRONT);
		await bigCard(page).locator('.os-pane-btn', { hasText: 'Tools' }).click();
		const tools = sideCard(page, 'Tools');
		const seed = tools.locator('.os-item', { hasText: 'Seed demo data' });
		const confirm = page.getByRole('alertdialog', { name: 'Confirm' });

		await tools.getByRole('button', { name: 'Add a tool' }).click();
		await tools.getByLabel('Name').fill('seed demo data');
		await tools.getByLabel('What it says to Claude').fill('Run the review.');
		await tools.getByRole('button', { name: 'Save tool' }).click();
		await page.locator('.os-toast', { hasText: 'already called' }).waitFor({ timeout: 5000 });
		expect(await tools.getByLabel('What it says to Claude').inputValue()).toBe('Run the review.');

		await tools.getByLabel('Name').fill('Review');
		await tools.getByRole('button', { name: 'Save tool' }).click();
		await waitUntil(() => requests.some((each) => each.includes('"name":"Review"')));
		h.server.store.dispatch({
			type: 'tools',
			tools: [
				...h.server.store.state.tools,
				{ id: 'review', name: 'Review', prompt: 'Run the review.' },
			],
		});
		await tools.getByRole('button', { name: 'Add a tool' }).waitFor({ timeout: 5000 });

		await seed.getByRole('button', { name: 'Run in the main session' }).click();
		await confirm.getByText("Send Seed demo data to store-front/main's main session?").waitFor();
		await confirm.getByRole('button', { name: 'Yes' }).click();
		await waitUntil(() => requests.some((each) => each.includes('"where":"main"')));
		// The request goes out before its turn is over: only then is the next click a new one.
		await confirm.waitFor({ state: 'detached', timeout: 5000 });

		await seed.getByRole('button', { name: 'Delete' }).click();
		await confirm.getByText(/Delete Seed demo data\?/).waitFor({ timeout: 5000 });
		await confirm.getByRole('button', { name: 'Yes' }).click();
		await waitUntil(() => requests.some((each) => each.startsWith('DELETE ')));
		await context.close();
	});

	it("a task's details: what it is about and its facts; a closed one is found and reopened", async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`);

		await waitForTitle(page, FRONT);
		await bigCard(page).locator('.os-pane-btn', { hasText: 'Tasks' }).click();
		await sideCard(page, 'Tasks').getByRole('button', { name: 'Show closed' }).click();
		const closed = sideCard(page, 'Closed tasks');

		await closed.getByRole('button', { name: /^Old cart banner/ }).click();
		const details = sideCard(page, 'Task details');

		await details.getByText('Take the banner off the cart page.').waitFor({ timeout: 5000 });
		await details.getByText('2 runs').waitFor({ timeout: 5000 });
		const before = h.server.effects.filter((effect) => effect === 'crew_task').length;

		await details.getByRole('button', { name: 'Reopen' }).click();
		await waitUntil(
			() => h.server.effects.filter((effect) => effect === 'crew_task').length > before,
		);
		await page.locator('.os-toast', { hasText: 'Reopened Old cart banner' }).waitFor();
		await context.close();
	});

	it("this Mac's usage in the bar; a machine notice stays until its ✕", async () => {
		h.server.store.dispatch({
			type: 'limits',
			limits: { fiveHour: 12, sevenDay: 40, resetsAt: null },
		});
		h.server.store.dispatch({ type: 'machine_notice', text: 'Stopped 2 sessions on studio-mini.' });

		const { context, page } = await open(`/chat/session/${FRONT}`);
		const notice = page.getByRole('alert').filter({ hasText: 'Stopped 2 sessions' });

		await page.getByText('week 40% · 5h 12%').waitFor({ timeout: 5000 });
		await notice.waitFor({ timeout: 5000 });
		await notice.getByRole('button', { name: 'Dismiss' }).click();
		await notice.waitFor({ state: 'detached', timeout: 5000 });
		expect(h.server.store.state.machineNotice).toBeNull();
		await context.close();
	});

	it('a tool runs as a task; Needs you opens beside, its button closes it, and a row opens its session', async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`);

		await waitForTitle(page, FRONT);
		await bigCard(page).locator('.os-pane-btn', { hasText: 'Tools' }).click();
		const tools = sideCard(page, 'Tools');

		await tools.getByText('Seed demo data').waitFor({ timeout: 5000 });
		await tools
			.locator('.os-item', { hasText: 'Seed demo data' })
			.getByRole('button', { name: 'Run as a task' })
			.click();
		await page
			.getByRole('alertdialog', { name: 'Confirm' })
			.getByRole('button', { name: 'Yes' })
			.click();
		await waitUntil(() => h.server.effects.includes('crew_task'));
		// The run loads the cards again; a click on what they showed before is refused.
		await page.locator('.os-toast', { hasText: 'started as a task' }).waitFor({ timeout: 5000 });
		await page.waitForFunction(() =>
			[...document.querySelectorAll<HTMLButtonElement>('.os-side button')].some(
				(button) => button.textContent === 'Run as a task' && !button.disabled,
			),
		);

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

	it('an image opens over the page, never in a tab; Esc closes it alone, a click beside it closes it, a click on it shows it full size', async () => {
		const name = `${'e'.repeat(32)}.svg`;
		const { context, page } = await open(`/chat/session/${FRONT}`);

		await context.route(`**/media?name=${name}`, (route) =>
			route.fulfill({
				contentType: 'image/svg+xml',
				body: '<svg xmlns="http://www.w3.org/2000/svg" width="2400" height="1600"><rect width="2400" height="1600" fill="teal"/></svg>',
			}),
		);
		await waitForTitle(page, FRONT);
		await bigCard(page).locator('.os-pane-btn', { hasText: 'Tools' }).click();
		await sideCard(page, 'Tools').waitFor({ timeout: 5000 });
		h.server.store.dispatch({ type: 'image', ref: FRONT, name, alt: 'login page' });
		const link = bigCard(page).locator('.shown-image');
		const dialog = page.getByRole('dialog', { name: 'login page' });
		const picture = dialog.getByRole('img');

		await link.click();
		await picture.waitFor({ timeout: 5000 });
		expect(context.pages()).toHaveLength(1);
		const fitted = await picture.boundingBox();

		expect(fitted && fitted.width > 1000 && fitted.width < 1440 && fitted.height < 900).toBe(true);
		await dialog.getByRole('button', { name: 'Show at full size' }).click();
		expect((await picture.boundingBox())?.width).toBe(2400);

		await page.keyboard.press('Escape');
		await dialog.waitFor({ state: 'detached', timeout: 5000 });
		// The card beside is still there: Esc was the picture's.
		expect(await sideCard(page, 'Tools').count()).toBe(1);

		await link.click();
		await picture.waitFor({ timeout: 5000 });
		await page.mouse.click(6, 450);
		await dialog.waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	});

	it("Agents on a session counts and lists its own, never another session's; the top bar has none", async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`);
		const start = (ref: string, taskId: string, description: string) =>
			h.server.store.dispatch({
				type: 'subagent_started',
				ref,
				taskId,
				agentType: 'Explore',
				description,
				isBackground: false,
				toolUseId: `tu-${taskId}`,
			});

		await waitForTitle(page, FRONT);
		start(SIGNALS, 'sa-9', 'find late events');
		start(FRONT, 'sa-8', 'find the cart callers');
		await bigCard(page).getByRole('button', { name: 'Agents 1' }).click();
		const card = sideCard(page, 'Agents');

		await card.getByRole('button', { name: /find the cart callers/ }).waitFor({ timeout: 5000 });
		expect(await card.getByText('find late events').count()).toBe(0);
		expect(await page.locator('.os-top').getByText(/agent/i).count()).toBe(0);

		await card.getByRole('button', { name: /find the cart callers/ }).click();
		await sideCard(page, 'Transcript').getByRole('button', { name: '← Agents' }).click();
		await card.waitFor({ timeout: 5000 });
		await bigCard(page).getByRole('button', { name: 'Agents 1' }).click();
		await card.waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	});

	it("an Agent call's line opens its sub-agent's transcript and report", async () => {
		const { context, page } = await open(`/chat/session/${FRONT}%232`);

		await bigCard(page)
			.getByRole('button', { name: /Agent find every retryPayment caller/ })
			.click();
		const transcript = sideCard(page, 'Transcript');

		await transcript
			.getByRole('region', { name: 'report' })
			.getByText('Three callers')
			.waitFor({ timeout: 5000 });
		await transcript.getByRole('button', { name: '← Agents' }).click();
		await sideCard(page, 'Agents').waitFor({ timeout: 5000 });
		await context.close();
	});
});

describe('diffs in the stream', () => {
	useFreshServer('test');

	it('a short diff shows whole; a long one stops at a line with the rest a click away', async () => {
		const long = Array.from({ length: 30 }, (_, index) => `+const line${index} = ${index};`);

		h.server.store.dispatch({
			type: 'diff',
			ref: SIGNALS,
			filePath: 'src/long.ts',
			lines: ['src/long.ts', ...long],
		});
		const { context, page } = await open(`/chat/session/${FRONT}`);

		await waitForTitle(page, FRONT);
		const short = bigCard(page).locator('.diff').first();

		// The stream scrolls, and never squeezes a diff's lines to fit.
		expect(await short.locator('.diff-lines > div').allInnerTexts()).toHaveLength(5);
		expect(await short.evaluate((diff) => diff.scrollHeight <= diff.clientHeight)).toBe(true);
		// Its row holds it: what follows starts below its last line, not over it.
		const after = await short.evaluate((diff) => {
			const next = diff.nextElementSibling?.getBoundingClientRect().top ?? Infinity;

			return next >= diff.getBoundingClientRect().bottom;
		});

		expect(after).toBe(true);
		expect(await short.getByRole('button').count()).toBe(0);

		await page.goto(h.server.url(`/chat/session/${SIGNALS}`));
		await waitForTitle(page, 'signals');
		const folded = bigCard(page).locator('.diff', { hasText: 'src/long.ts' });

		await folded.scrollIntoViewIfNeeded();
		expect(await folded.locator('.diff-lines > div').count()).toBe(12);
		expect(await folded.evaluate((diff) => diff.scrollHeight <= diff.clientHeight)).toBe(true);
		await folded.getByRole('button', { name: 'Show 19 more lines' }).click();
		expect(await folded.locator('.diff-lines > div').count()).toBe(31);
		expect(await folded.getByRole('button').count()).toBe(0);
		await context.close();
	});
});
