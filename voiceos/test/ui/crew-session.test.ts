// crew's first run and the Crew session in a real browser: how it opens, what it records, the
// workstream it works on beside it, and what still works when its Claude does not.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { Page } from 'playwright';
import type { SetupCommand } from '../../src/crew/commands.js';
import { SETUP_REF } from '../../src/shared/machine-ref.js';
import { NO_KEYS } from '../support/scripted-os.js';
import { API, FRONT } from './os-seed.js';
import {
	bigCard,
	h,
	listOverflow,
	open,
	openQuiet,
	registerHarness,
	sideCard,
	useFreshServer,
	waitForTitle,
	waitUntil,
	watchPageErrors,
} from './voice-os-harness.js';

setDefaultTimeout(20_000);
registerHarness();

const commandsOf = (type: SetupCommand['type']): SetupCommand[] =>
	h.server.crew.calls.filter((call) => call.command.type === type).map((call) => call.command);

const firstRun = (page: Page) => page.getByRole('main', { name: 'First run' });

const crewBox = (page: Page) => bigCard(page).locator('.os-box textarea');

const PHONE = { width: 390, height: 844 };

// What Crew's Claude ran, as its stream shows it.
const crewRan = (command: string) => {
	h.server.store.dispatch({
		type: 'tool',
		ref: SETUP_REF,
		name: 'Bash',
		summary: `run ${command}`,
	});
	h.server.store.dispatch({ type: 'tool_result', ref: SETUP_REF, ok: true, summary: 'ok' });
};

// store-front/main installing again, in crew's own records.
const reinstall = async () => {
	const main = h.server.crew.machines.local?.worktrees.find((row) => row.ref === FRONT);

	if (main) {
		main.devRunning = false;
	}

	await h.server.crew.runCrew('local', { type: 'setup_rerun', ref: FRONT });
};

describe('the first run', () => {
	useFreshServer('test', NO_KEYS);

	const openFirst = async (viewport?: { width: number; height: number }) => {
		h.server.store.dispatch({ type: 'set_onboarded', onboarded: false });

		return open('/', viewport);
	};

	it('no Claude Code → how to get it; installed and signed in meanwhile → on by itself, then Crew', async () => {
		h.server.claude.status = { isInstalled: false, isSignedIn: null };
		const { context, page } = await openFirst();

		await page.getByRole('heading', { name: 'Install Claude Code first' }).waitFor();
		expect(await firstRun(page).locator('code').allInnerTexts()).toEqual([
			'curl -fsSL https://claude.ai/install.sh | bash',
			'claude',
		]);

		h.server.claude.status = { isInstalled: true, isSignedIn: false };
		await page.getByRole('heading', { name: 'Sign in to Claude Code' }).waitFor();
		h.server.claude.status = { isInstalled: true, isSignedIn: true };
		await page.getByRole('heading', { name: 'Add your voice keys' }).waitFor();
		expect(h.server.store.state.onboarded).toBe(false);

		await page.getByRole('button', { name: "Skip, I'll type" }).click();
		await waitForTitle(page, 'Crew');
		expect(h.server.store.state.onboarded).toBe(true);

		await page.reload();
		await waitForTitle(page, 'Crew');
		expect(await firstRun(page).count()).toBe(0);
		await context.close();
	});

	it('Claude Code cannot be asked → Continue anyway is there all the same', async () => {
		h.server.claude.status = null;
		const { context, page } = await openFirst();

		await page.getByRole('button', { name: 'Continue anyway' }).click();
		await page.getByRole('heading', { name: 'Add your voice keys' }).waitFor();
		await context.close();
	});

	it('a key added there goes to crew alone, never to the tab’s session', async () => {
		const { context, page } = await openFirst();
		const soniox = firstRun(page).locator('[data-key="soniox"]');

		await soniox.getByRole('button', { name: 'Add key for Soniox' }).click();
		await soniox.locator('input').fill('soniox-secret');
		await soniox.getByRole('button', { name: 'Save' }).click();
		await waitUntil(() => commandsOf('keys_set').length === 1);
		await firstRun(page).locator('.fr-actions').getByRole('button').click();
		await waitForTitle(page, 'Crew');
		expect(JSON.stringify(h.os.received)).not.toContain('soniox-secret');
		await context.close();
	});

	it('leaving it could not be saved → Chat all the same; asked again on the next load', async () => {
		const { context, page } = await openFirst();

		await page.route('**/api/v1/onboarded', (route) => route.abort());
		await page.getByRole('button', { name: "Skip, I'll type" }).click();
		await waitForTitle(page, 'Crew');
		await page.reload();
		await firstRun(page).waitFor();
		await context.close();
	});

	it('at phone width every step fits', async () => {
		h.server.claude.status = { isInstalled: false, isSignedIn: null };
		const { context, page } = await openFirst(PHONE);

		await page.getByRole('heading', { name: 'Install Claude Code first' }).waitFor();
		expect(await listOverflow(page)).toEqual([]);
		await page.getByRole('button', { name: 'Continue anyway' }).click();
		await page.getByRole('heading', { name: 'Add your voice keys' }).waitFor();
		expect(await listOverflow(page)).toEqual([]);
		await context.close();
	});
});

describe('the Crew session', () => {
	useFreshServer('test');

	it('nothing said yet → what it is for and what to say, from the repos crew knows; a whole sentence pressed twice is sent once', async () => {
		const { context, page } = await openQuiet('/');
		const words = 'Make a workstream with store-front and store-api, and start its dev servers';

		await waitForTitle(page, 'Crew');
		await bigCard(page).getByRole('button', { name: words }).dblclick();
		await bigCard(page).locator('.os-crew-hello').waitFor({ state: 'detached' });
		const listSaid = () =>
			h.server.store.state.sessions.setup?.stream.filter(
				(item) => item.kind === 'user' && item.text === words,
			) ?? [];

		await waitUntil(() => listSaid().length > 0);
		await page.waitForTimeout(300);
		expect(listSaid()).toHaveLength(1);
		expect(await crewBox(page).inputValue()).toBe('');
		await context.close();
	});

	it('one to finish (…) → in its box, ready to type, on a phone too; nothing sent', async () => {
		const { context, page } = await openQuiet('/', PHONE);

		await waitForTitle(page, 'Crew');
		await bigCard(page).locator('.os-crew-hello .os-row-btn', { hasText: '…' }).first().click();
		expect(await crewBox(page).inputValue()).toEndWith(' ');
		expect(await crewBox(page).evaluate((box) => box === document.activeElement)).toBe(true);
		expect(h.server.store.state.sessions.setup?.stream ?? []).toEqual([]);
		await context.close();
	});

	it('no active session → first all the same, how to start one under it', async () => {
		for (const ref of [...h.server.store.state.active]) {
			h.server.store.dispatch({ type: 'deactivate', ref });
		}

		const { context, page } = await openQuiet('/chat/sessions');
		const start = bigCard(page).getByRole('button', { name: 'Start a session' });

		await start.waitFor();
		const crew = await bigCard(page).locator('.os-group').first().boundingBox();
		const below = await start.boundingBox();

		expect(crew && below && crew.y + crew.height <= below.y).toBe(true);
		await context.close();
	});

	it('first in the list, with no close, details or deactivate: always there', async () => {
		const { context, page } = await openQuiet('/chat/sessions');
		const groups = bigCard(page).locator('.os-group');
		const crew = groups.first();

		await crew.waitFor();
		expect(await crew.getAttribute('aria-label')).toBe('Crew');
		expect(await crew.getByRole('button', { name: /Deactivate|Details|Activate/ }).count()).toBe(0);
		await crew.getByRole('button', { name: 'Open' }).click();
		await waitForTitle(page, 'Crew');
		expect(
			await bigCard(page)
				.getByRole('button', { name: /Close|Details|Deactivate/ })
				.count(),
		).toBe(0);
		await context.close();
	});

	it('its own agents are listed beside it, as on any session', async () => {
		const { context, page } = await openQuiet('/');

		await waitForTitle(page, 'Crew');
		h.server.store.dispatch({
			type: 'subagent_started',
			ref: SETUP_REF,
			taskId: 'sa-crew',
			agentType: 'Explore',
			description: 'find how signals starts',
			isBackground: false,
			toolUseId: 'tu-sa-crew',
		});
		await bigCard(page).getByRole('button', { name: 'Agents 1' }).click();
		await sideCard(page, 'Agents')
			.getByRole('button', { name: /find how signals starts/ })
			.waitFor();
		await context.close();
	});

	it('a crew command that recorded something → "✓ recorded" under it', async () => {
		crewRan('crew dev add signals --name=web --port=3000');
		const { context, page } = await openQuiet('/');

		await waitForTitle(page, 'Crew');
		await page.locator('.rec-line', { hasText: 'recorded · Dev server: web :3000' }).waitFor();
		await context.close();
	});

	it('its question stands in Needs you like any session’s', async () => {
		h.server.store.dispatch({
			type: 'ask_opened',
			ask: {
				id: 'crew-q',
				ref: SETUP_REF,
				at: 1,
				kind: 'question',
				input: {},
				questions: [
					{
						question: 'Which Redis?',
						multiSelect: false,
						options: [{ label: 'The one on :6379' }, { label: 'None' }],
					},
				],
			},
		});
		const { context, page } = await openQuiet(`/chat/session/${API}`);

		await page.getByRole('button', { name: /6 need you/ }).click();
		await page.getByText('Which Redis?').first().waitFor();
		await context.close();
	});

	it('a workstream it works on, installing → its card opens beside by itself; closed, it stays closed', async () => {
		await reinstall();
		crewRan(`crew setup ${FRONT}`);
		const { context, page } = await openQuiet('/');
		const card = sideCard(page, FRONT);

		await card.waitFor();
		await card.getByRole('button', { name: `Close ${FRONT}` }).click();
		await card.waitFor({ state: 'detached' });
		await Bun.sleep(1000);
		expect(await card.count()).toBe(0);

		// Its button brings it back.
		await bigCard(page).getByRole('button', { name: 'Dev servers' }).click();
		await card.waitFor();
		await context.close();
	});

	it('running already → a button, never a card by itself', async () => {
		crewRan(`crew dev check ${FRONT}`);
		const { context, page } = await openQuiet('/');

		await bigCard(page).getByRole('button', { name: 'Dev servers' }).waitFor();
		await Bun.sleep(600);
		expect(await sideCard(page, FRONT).count()).toBe(0);
		await context.close();
	});

	it('on a phone an install opens nothing over the conversation', async () => {
		await reinstall();
		crewRan(`crew setup ${FRONT}`);
		const { context, page } = await openQuiet('/', PHONE);

		await bigCard(page).getByRole('button', { name: 'Dev servers' }).waitFor();
		await Bun.sleep(600);
		expect(await page.locator('.os-side').count()).toBe(0);
		await context.close();
	});

	it('the first run passed without Claude Code → Crew says what to install, then what it is for', async () => {
		h.server.claude.status = { isInstalled: false, isSignedIn: null };
		// What the server's refused start says (sessions/manager.ts).
		h.server.store.dispatch({
			type: 'worker_exited',
			ref: SETUP_REF,
			error: 'Claude Code is not installed on this machine.',
		});
		const { context, page } = await openQuiet('/');
		const hello = bigCard(page).locator('.os-crew-hello');

		await hello.getByText('Install Claude Code first').waitFor();
		expect(await hello.locator('code').first().innerText()).toContain('claude.ai/install.sh');
		h.server.claude.status = { isInstalled: true, isSignedIn: true };
		await hello.getByText('I set up your repos').waitFor();
		await context.close();
	});

	it('something destructive waits on its card: Deny, then Allow, each its own answer', async () => {
		const ask = (id: string, command: string) =>
			h.server.store.dispatch({
				type: 'ask_opened',
				ask: {
					id,
					ref: SETUP_REF,
					at: 1,
					kind: 'permission',
					toolName: 'Bash',
					summary: `run ${command}`,
					input: { command },
					suggestions: [],
				},
			});
		const isOpen = (id: string) => h.server.store.state.asks.some((each) => each.id === id);

		ask('guard-1', 'crew rm store-front');
		const { context, page } = await openQuiet('/');

		const sheet = page.getByRole('region', { name: 'permission' });

		await sheet.getByText('crew rm store-front').first().waitFor();
		await sheet.getByRole('button', { name: 'Deny', exact: true }).click();
		await waitUntil(() => !isOpen('guard-1'));
		ask('guard-2', 'crew rm store-api');
		// A click on the answered card is refused, so the next one has to be up.
		await sheet.getByText('crew rm store-api').first().waitFor();
		await sheet
			.getByRole('button', { name: /^Allow/ })
			.first()
			.click();
		await waitUntil(() => !isOpen('guard-2'));
		await context.close();
	});

	it('words typed while its Claude is stopped → kept, and it is started again for them', async () => {
		h.server.store.dispatch({ type: 'worker_exited', ref: SETUP_REF, error: 'spawn ENOENT' });
		const { context, page } = await openQuiet('/');

		await bigCard(page).getByText('spawn ENOENT').first().waitFor();
		h.server.effects.length = 0;
		await crewBox(page).fill('add signals');
		await crewBox(page).press('Enter');
		await waitUntil(() => {
			const session = h.server.store.state.sessions[SETUP_REF];

			return (
				session?.queue.some((queued) => queued.text === 'add signals') ||
				session?.stream.some((item) => item.kind === 'user' && item.text === 'add signals') ||
				false
			);
		});
		await waitUntil(() => h.server.effects.includes('worker_start'));
		await context.close();
	});

	it('on a phone a long command it asks about stays inside the screen', async () => {
		h.server.store.dispatch({
			type: 'ask_opened',
			ask: {
				id: 'guard-long',
				ref: SETUP_REF,
				at: 1,
				kind: 'permission',
				toolName: 'Bash',
				summary: 'run crew rm workstream',
				input: { command: `crew rm workstream store-front/${'a-long-name-'.repeat(12)}` },
				suggestions: [],
			},
		});
		const { context, page } = await openQuiet('/', PHONE);

		await page.getByRole('region', { name: 'permission' }).waitFor();
		expect(await listOverflow(page)).toEqual([]);
		await context.close();
	});

	it('its Claude stopped → its reason and Restart; the pages of what crew holds work without it', async () => {
		h.server.store.dispatch({ type: 'worker_exited', ref: SETUP_REF, error: 'spawn ENOENT' });
		const { context, page } = await openQuiet('/chat/workstreams');

		await bigCard(page)
			.locator(`[data-ref="${FRONT}"]`)
			.getByRole('button', { name: 'Open' })
			.click();
		await sideCard(page, FRONT).getByRole('button', { name: 'Restart' }).click();
		await waitUntil(() => commandsOf('dev_restart').length === 1);
		await page.getByRole('button', { name: 'crew Chat' }).click();
		await waitForTitle(page, 'Crew');
		await bigCard(page).getByText('spawn ENOENT').first().waitFor();
		h.server.effects.length = 0;
		await bigCard(page).getByRole('button', { name: 'Restart' }).click();
		await waitUntil(() => h.server.effects.includes('worker_start'));
		await bigCard(page).getByText('spawn ENOENT').first().waitFor({ state: 'detached' });
		await context.close();
	});
});

describe('the way in', () => {
	useFreshServer();

	it('without signing in → how to open crew, and no state', async () => {
		const context = await h.browser.newContext();
		const page = await context.newPage();

		watchPageErrors(page);
		await page.goto(h.server.url('/'));
		await page
			.getByText(/from a terminal|in a terminal/)
			.first()
			.waitFor({ timeout: 10_000 });
		expect(await page.locator('.os-pane').count()).toBe(0);
		await context.close();
	});

	it.each([
		['/setup/workstream/store-front/main', 'Workstreams'],
		['/setup/repo/signals/edit', 'Repos'],
		['/setup/settings', 'Settings'],
		['/setup/chat', 'Crew'],
		['/setup', 'Crew'],
	])('%s, a bookmark from Set up → %s', async (path, title) => {
		const { context, page } = await openQuiet(path);

		await waitForTitle(page, title);
		await waitUntil(() => new URL(page.url()).pathname.startsWith('/chat'));
		await context.close();
	});
});
