// The Voice OS tab in a real browser: the real page and gateway, a store the test drives, the chat
// API between them (the tab never opens the page's WebSocket), and a fake generative-ui session
// server (test/support/fake-genui.ts) that places the panes. Here: the tab, the big card, words and
// voice, the side cards.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { COOKIE_NAME } from '../../src/gateway/auth.js';
import { TOOL } from '../../src/shared/genui-tools.js';
import { Store } from '../../src/state/store.js';
import { PAGE_TOKEN } from './page-server.js';
import { API, FRONT, SIGNALS } from './os-seed.js';
import {
	blur,
	bigCard,
	h,
	open,
	registerHarness,
	sayTo,
	sessionIdOf,
	sessionOf,
	sideCard,
	startSeeded,
	titleOf,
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

	it("a fresh tab at /os opens on Sessions, never a session picked for you; reads only the chat API and the session server, and tells crew the session's id", async () => {
		// Signed in by its cookie, never through /login: that lands on Home, whose Chat half opens a
		// WebSocket of its own.
		const context = await h.browser.newContext({ viewport: { width: 1440, height: 900 } });

		await context.addCookies([{ name: COOKIE_NAME, value: PAGE_TOKEN, url: h.server.url('/') }]);
		const page = await context.newPage();
		const sockets: string[] = [];

		watchPageErrors(page);
		page.on('websocket', (socket) => sockets.push(socket.url()));
		await page.goto(h.server.url('/os'));
		await waitForTitle(page, 'Sessions');
		await waitUntil(() => page.url().endsWith('/os/sessions'));
		// Things need the developer, and still nothing opens on its own.
		expect(await page.getByRole('button', { name: /5 need you/ }).count()).toBe(1);
		expect(await page.locator(`.os-pane[data-tool="${TOOL.session}"]`).count()).toBe(0);
		expect(await page.locator('.os-pane').count()).toBe(1);
		// The only socket is the session server's: never the page's own.
		expect(sockets.every((url) => url.startsWith(h.genui.url.replace('http', 'ws')))).toBe(true);
		expect(sockets.length).toBeGreaterThan(0);

		const id = await sessionIdOf(page);

		expect(h.server.genuiSessions).toContain(id);
		await context.close();
	});

	it('a deep link opens its session; a reload keeps what was on screen', async () => {
		const { context, page } = await open(`/os/session/${API}`);

		await waitForTitle(page, API);
		await page.locator('.os-top .os-lists').getByRole('button', { name: 'All tasks' }).click();
		await waitForTitle(page, 'All tasks');
		await waitUntil(() => page.url().endsWith('/os/tasks'));

		await page.reload();
		await waitForTitle(page, 'All tasks');
		expect(new URL(page.url()).pathname).toBe('/os/tasks');
		expect(await page.getByRole('button', { name: `Go back to ${API}` }).count()).toBe(1);
		await context.close();
	});

	it('closing the last card lands on Sessions, never an empty stage', async () => {
		const { context, page } = await open(`/os/session/${FRONT}`);

		await waitForTitle(page, FRONT);
		h.genui.closeAll(await sessionIdOf(page));
		await waitForTitle(page, 'Sessions');
		await waitUntil(() => page.url().endsWith('/os/sessions'));
		expect(await page.locator(`.os-pane[data-tool="${TOOL.session}"]`).count()).toBe(0);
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

	it('nothing parked → no rail: the big card spans the width, the lists sit in the top bar; the first parked entry brings the rail and its lists back', async () => {
		const { context, page } = await open(`/os/session/${FRONT}`);
		const rail = page.getByRole('navigation', { name: 'Recently open' });

		await waitForTitle(page, FRONT);
		expect(await rail.count()).toBe(0);
		expect(await page.locator('.os-top .os-lists .os-pane-btn').allInnerTexts()).toEqual([
			'Sessions',
			'All tasks',
		]);
		const body = await page.locator('.os-body').boundingBox();
		const wide = await bigCard(page).boundingBox();

		// The body's own padding on both sides, nothing else.
		expect(body && wide && Math.round(body.width - wide.width)).toBe(48);

		await page.locator('.os-top .os-lists').getByRole('button', { name: 'Sessions' }).click();
		await waitForTitle(page, 'Sessions');
		await rail.waitFor({ timeout: 5000 });
		expect(await page.locator('.os-top .os-lists').count()).toBe(0);
		expect(await rail.locator('.os-rail-lists .os-pane-btn').allInnerTexts()).toEqual([
			'Sessions',
			'All tasks',
		]);
		const narrow = await bigCard(page).boundingBox();

		expect(narrow && wide && narrow.x > wide.x + 200).toBe(true);
		await context.close();
	});

	it('opening a list parks the session on the left; Back walks back what was open, each once; ⌘Z undoes; an entry brings its group back', async () => {
		const { context, page } = await open(`/os/session/${FRONT}`);

		await waitForTitle(page, FRONT);

		await page.locator('.os-lists').getByRole('button', { name: 'Sessions' }).click();
		await waitForTitle(page, 'Sessions');
		await waitUntil(() => page.url().endsWith('/os/sessions'));

		const entry = page.getByRole('button', { name: `Go back to ${FRONT}` });

		await entry.waitFor({ timeout: 5000 });
		// Three lines of text: its title, its state, what it waits on, each with its whole text on hover.
		expect((await entry.innerText()).split('\n')).toEqual([
			FRONT,
			'Needs you · permission',
			'Run pnpm add @stripe/stripe-js?',
		]);
		expect(await entry.locator('.os-entry-sub').getAttribute('title')).toBe(
			'Run pnpm add @stripe/stripe-js?',
		);

		await bigCard(page)
			.locator(`[data-ref="${API}"]`)
			.getByRole('button', { name: 'Open' })
			.click();
		await waitForTitle(page, API);
		expect(await page.locator('.os-entry-title').allInnerTexts()).toEqual(['Sessions', FRONT]);

		await page.getByRole('button', { name: /Back/ }).click();
		await waitForTitle(page, 'Sessions');
		// Back again: back past Sessions to where it started, never back to what Back just left.
		await page.getByRole('button', { name: /Back/ }).click();
		await waitForTitle(page, FRONT);
		expect(await page.getByRole('button', { name: /Back/ }).isDisabled()).toBe(true);

		await blur(page);
		await page.keyboard.press('ControlOrMeta+z');
		await waitForTitle(page, 'Sessions');

		await page.locator('.os-lists').getByRole('button', { name: 'All tasks' }).click();
		await waitForTitle(page, 'All tasks');
		await page.getByRole('button', { name: `Go back to ${FRONT}` }).click();
		await waitForTitle(page, FRONT);
		await context.close();
	});

	it('a link to another session in a kept workspace → that session, not the one kept', async () => {
		const { context, page } = await open(`/os/session/${FRONT}`);

		await waitForTitle(page, FRONT);
		await page.goto(h.server.url(`/os/session/${API}`));
		await waitForTitle(page, API);
		await waitUntil(() => page.url().endsWith(`/os/session/${API}`));
		await context.close();
	});

	it('the tab opened again at another session, without a reload → that session, by its ref', async () => {
		const { context, page } = await open(`/os/session/${FRONT}`);

		await waitForTitle(page, FRONT);
		await page.getByRole('button', { name: 'crew Voice OS' }).click();
		await page.waitForURL((url) => url.pathname === '/');
		// The page's own router, as a link inside the page moves it: the workspace is the one made for
		// store-front, whose address root would open store-front.
		await page.evaluate((path) => {
			history.pushState(null, '', path);
			window.dispatchEvent(new PopStateEvent('popstate'));
		}, `/os/session/${API}`);
		await waitForTitle(page, API);
		expect(
			h.genui.received.some(
				(message) => message.type === 'run_action' && message.actionId === 'open_session',
			),
		).toBe(true);
		await context.close();
	});

	it('the session id post refused once → posted again a moment later', async () => {
		const before = h.server.genuiSessions.length;
		const { context, page } = await open(
			`/os/session/${FRONT}`,
			undefined,
			h.server,
			async (tab) => {
				let refused = false;

				await tab.route('**/api/v1/genui/session', (route) => {
					if (refused) {
						return route.continue();
					}

					refused = true;

					return route.fulfill({
						status: 503,
						contentType: 'application/json',
						body: JSON.stringify({ error: { code: 'UNAVAILABLE', message: 'busy' } }),
					});
				});
			},
		);

		await waitForTitle(page, FRONT);
		await waitUntil(() => h.server.genuiSessions.length > before, 8000);
		expect(h.server.genuiSessions.length).toBe(before + 1);
		await context.close();
	});

	it('the tab looked at again → the session id told again, so news keeps coming to an open tab', async () => {
		const { context, page } = await open(`/os/session/${FRONT}`);

		await waitForTitle(page, FRONT);

		const id = await sessionIdOf(page);

		await waitUntil(() => h.server.genuiSessions.includes(id));

		const before = h.server.genuiSessions.length;

		await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
		await waitUntil(() => h.server.genuiSessions.length > before, 5000);
		expect(h.server.genuiSessions.at(-1)).toBe(id);
		await context.close();
	});

	it('a tab left open half an hour → the session id told again, well inside the two hours Voice OS keeps it', async () => {
		const { context, page } = await open(`/os/session/${FRONT}`, undefined, h.server, (tab) =>
			tab.clock.install(),
		);

		await waitForTitle(page, FRONT);

		const id = await sessionIdOf(page);

		await waitUntil(() => h.server.genuiSessions.includes(id));

		const before = h.server.genuiSessions.length;

		await page.clock.runFor('30:01');
		await waitUntil(() => h.server.genuiSessions.length > before, 5000);
		expect(h.server.genuiSessions.at(-1)).toBe(id);
		await context.close();
	});

	it('⌘Z in the message box undoes typing there, never goes back', async () => {
		const { context, page } = await open(`/os/session/${FRONT}`);

		await waitForTitle(page, FRONT);
		await page.locator('.os-lists').getByRole('button', { name: 'Sessions' }).click();
		await waitForTitle(page, 'Sessions');
		await page.getByRole('button', { name: `Go back to ${FRONT}` }).click();
		await waitForTitle(page, FRONT);

		const box = page.getByRole('textbox', { name: /Message to/ });

		const undos = () => h.genui.received.filter((message) => message.type === 'undo').length;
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
			h.server.store.dispatch({ type: 'session_notice', ref: API, text: `older line ${index}` });
		}

		const { context, page } = await open(`/os/session/${API}`);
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

describe('words and voice', () => {
	useFreshServer();

	it('requests in words take the same path as clicks: "show the dev servers", "open all tasks"', async () => {
		const { context, page } = await open(`/os/session/${SIGNALS}`);
		const say = (text: string) => sayTo(page, text);

		await waitForTitle(page, 'signals');
		await say('show the dev servers');
		await sideCard(page, 'Dev servers').waitFor({ timeout: 5000 });

		await say('open all tasks');
		await waitForTitle(page, 'All tasks');
		expect(h.genui.said).toEqual(['show the dev servers', 'open all tasks']);
		// The list keeps voice: the box's own button in its foot, and the last request above it.
		await bigCard(page).locator('.os-voice').waitFor({ timeout: 5000 });
		await page.getByRole('status').filter({ hasText: 'open all tasks' }).waitFor({ timeout: 5000 });
		await context.close();
	});

	it("each turn reaches crew's log with its pick and what ran; a dictation's words never do", async () => {
		const { context, page } = await open(`/os/session/${SIGNALS}`);
		const posted: Record<string, unknown>[] = [];
		const bodies: string[] = [];

		page.on('request', (request) => {
			if (request.url().endsWith('/api/v1/log/turn')) {
				bodies.push(request.postData() ?? '');
				posted.push(request.postDataJSON() as Record<string, unknown>);
			}
		});
		await waitForTitle(page, 'signals');
		const sessionId = await sessionIdOf(page);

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
		await page.goto(page.url().replace(/\/os\/.*/, `/os/session/${SIGNALS}`));
		await waitForTitle(page, 'signals');
		await h.genui.speak(sessionId, 'Input, the cart totals are wrong.');
		await bigCard(page).locator('.os-dictation').waitFor({ timeout: 5000 });
		await waitUntil(() => posted.some((each) => each.outcome === 'dictate'));
		expect(posted.find((each) => each.outcome === 'dictate')).toMatchObject({
			heardLength: 'Input, the cart totals are wrong.'.length,
			dictating: true,
		});
		expect(bodies.join('\n')).not.toContain('cart totals');
		await context.close();
	});

	it('the voice button turns voice off and on through the session server', async () => {
		// This describe's server heard the tabs before this one.
		const before = h.genui.received.length;
		const { context, page } = await open(`/os/session/${SIGNALS}`);

		await waitForTitle(page, 'signals');
		const voice = bigCard(page).locator('.os-composer .os-voice');

		// On by itself as the tab opened.
		await bigCard(page).locator('.os-voice[data-voice="on"]').waitFor({ timeout: 5000 });
		await voice.click();
		await bigCard(page).locator('.os-voice[data-voice="off"]').waitFor({ timeout: 5000 });
		await voice.click();
		await bigCard(page).locator('.os-voice[data-voice="on"]').waitFor({ timeout: 5000 });
		expect(h.genui.received.slice(before).filter((message) => message.type === 'voice')).toEqual([
			{ type: 'voice', on: true },
			{ type: 'voice', on: false },
			{ type: 'voice', on: true },
		]);
		await context.close();
	});

	it('news from Voice OS shows as a toast; its Open brings the session it names up', async () => {
		const { context, page } = await open(`/os/session/${SIGNALS}`);

		await waitForTitle(page, 'signals');
		h.genui.announce(await sessionIdOf(page), {
			id: 'turn:1',
			text: 'store-front finished.',
			open: { tool: 'session', args: { ref: FRONT } },
		});
		const toast = page.locator('.os-toast', { hasText: 'store-front finished.' });

		await toast.waitFor({ timeout: 5000 });
		await toast.getByRole('button', { name: 'Open' }).click();
		await waitUntil(() => h.genui.received.some((message) => message.type === 'open_announced'));
		await waitForTitle(page, FRONT);
		await context.close();
	});

	it("the last request's caption has its own room: the list above it ends clear, and so does a stream", async () => {
		const { context, page } = await open('/os/tasks', { width: 1728, height: 700 });

		await waitForTitle(page, 'All tasks');
		h.genui.sayTurn(await sessionIdOf(page), 'is checkout retry done', 'Checkout retry is done.');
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

		await page.goto(h.server.url(`/os/session/${FRONT}`));
		await waitForTitle(page, FRONT);
		h.genui.sayTurn(await sessionIdOf(page), 'is checkout retry done', 'Checkout retry is done.');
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
		const { context, page } = await open(`/os/session/${SIGNALS}`);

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

		await logs.getByRole('log').waitFor({ timeout: 5000 });
		expect(await logs.getByRole('tab').allInnerTexts()).toEqual(['ingest', 'worker']);
		await logs.getByRole('button', { name: '← Dev servers' }).click();
		await servers.waitFor({ timeout: 5000 });
		await context.close();
	});

	it('Run clicked twice at once asks once and starts one task; once its turn is over, well inside the let-go, it runs again', async () => {
		const { context, page } = await open(`/os/session/${FRONT}`);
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
			.getByRole('button', { name: 'Run' });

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
					(button) => button.textContent === 'Run' && !button.disabled,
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
		await page
			.getByRole('alertdialog', { name: 'Confirm' })
			.getByRole('button', { name: 'Yes' })
			.click();
		await waitUntil(() => h.server.effects.includes('crew_task'));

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
		const { context, page } = await open(`/os/session/${FRONT}`);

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

		await page.goto(h.server.url(`/os/session/${SIGNALS}`));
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
