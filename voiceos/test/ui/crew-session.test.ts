// The Crew session in a real browser: how it opens, what it records, the
// workstream it works on beside it, and what still works when its Claude does not.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { Page } from 'playwright';
import type { SetupCommand } from '../../src/crew/commands.js';
import { SETUP_REF } from '../../src/shared/machine-ref.js';
import { API, FRONT } from './os-seed.js';
import {
	bigCard,
	h,
	listOverflow,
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

const crewBox = (page: Page) => bigCard(page).locator('.os-box textarea');

const CREW_PATH = `/chat/session/${SETUP_REF}`;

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

describe('the Setup session', () => {
	useFreshServer('test');

	it('nothing said yet → what it is for and what to say, from the repos crew knows; a whole sentence pressed twice is sent once', async () => {
		const { context, page } = await openQuiet(CREW_PATH);
		const words = 'Make a workstream with store-front and store-api, and start its dev servers';

		await waitForTitle(page, 'Setup');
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
		const { context, page } = await openQuiet(CREW_PATH, PHONE);

		await waitForTitle(page, 'Setup');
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
		expect(await crew.getAttribute('aria-label')).toBe('Setup');
		expect(await crew.getByRole('button', { name: /Deactivate|Details|Activate/ }).count()).toBe(0);
		await crew.getByRole('button', { name: 'Open' }).click();
		await waitForTitle(page, 'Setup');
		expect(
			await bigCard(page)
				.getByRole('button', { name: /Close|Details|Deactivate/ })
				.count(),
		).toBe(0);
		await context.close();
	});

	it('its own agents are listed beside it, as on any session', async () => {
		const { context, page } = await openQuiet(CREW_PATH);

		await waitForTitle(page, 'Setup');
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
		const { context, page } = await openQuiet(CREW_PATH);

		await waitForTitle(page, 'Setup');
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

	it('a repo it sets up → its checks open beside by themselves; closed, they stay closed', async () => {
		h.server.store.dispatch({ type: 'turn_started', ref: SETUP_REF });
		crewRan('crew check repo store-front --wait');
		const { context, page } = await openQuiet(CREW_PATH);
		const card = sideCard(page, 'Checks');

		await card.getByRole('region', { name: 'store-front' }).waitFor();
		await card.getByRole('button', { name: 'Close Checks' }).click();
		await card.waitFor({ state: 'detached' });
		await Bun.sleep(1000);
		expect(await card.count()).toBe(0);

		// Its button brings them back.
		await bigCard(page).getByRole('button', { name: 'Checks' }).click();
		await card.waitFor();
		await context.close();
	});

	it('closed, then Setup sets up another repo → its checks open again', async () => {
		h.server.store.dispatch({ type: 'turn_started', ref: SETUP_REF });
		crewRan('crew check repo store-front --wait');
		const { context, page } = await openQuiet(CREW_PATH);
		const card = sideCard(page, 'Checks');

		await card.getByRole('region', { name: 'store-front' }).waitFor();
		crewRan('crew rm repo store-front');
		await card.waitFor({ state: 'detached' });
		crewRan('crew check repo store-api --wait');
		await card.getByRole('region', { name: 'store-api' }).waitFor();
		await context.close();
	});

	it('what it set up is removed → its checks close', async () => {
		h.server.store.dispatch({ type: 'turn_started', ref: SETUP_REF });
		crewRan('crew check repo store-front --wait');
		const { context, page } = await openQuiet(CREW_PATH);
		const card = sideCard(page, 'Checks');

		await card.getByRole('region', { name: 'store-front' }).waitFor();
		crewRan('crew rm repo store-front');
		await card.waitFor({ state: 'detached' });
		await waitForTitle(page, 'Setup');
		await context.close();
	});

	it('removed by anyone else once Setup is done → its checks close too', async () => {
		const add: SetupCommand = {
			type: 'add_project',
			name: 'infra-ops',
			url: 'git@github.com:acme/infra-ops.git',
		};

		await h.server.crew.runCrew('local', add);
		h.server.store.dispatch({ type: 'turn_started', ref: SETUP_REF });
		crewRan('crew check repo infra-ops --wait');
		const { context, page } = await openQuiet(CREW_PATH);
		const card = sideCard(page, 'Checks');

		await card.locator('[data-check="added"][data-state="ok"]').waitFor();
		h.server.store.dispatch({ type: 'turn_ended', ref: SETUP_REF, costUsd: 0, text: 'Done.' });
		await h.server.crew.runCrew('local', { type: 'rm_project', name: 'infra-ops', confirm: true });
		await card.waitFor({ state: 'detached' });
		await context.close();
	});

	it('one long line that does it all → every check, and only its start shown', async () => {
		const command = `crew add repo store-front --path=/code/store-front && ${'crew ls repos && '.repeat(10)}crew add workstream ${FRONT} store-front`;

		h.server.store.dispatch({ type: 'turn_started', ref: SETUP_REF });
		crewRan(command);
		const { context, page } = await openQuiet(CREW_PATH);

		await sideCard(page, 'Checks').getByRole('region', { name: FRONT }).waitFor();
		const line = await bigCard(page)
			.locator('.line.tool', { hasText: 'crew add repo store-front' })
			.innerText();

		expect(line.length).toBeLessThan(160);
		await context.close();
	});

	it('set up and over → Setup’s card has no button about one project', async () => {
		crewRan('crew check repo store-front --wait');
		crewRan(`crew setup status ${FRONT}`);
		h.server.store.dispatch({ type: 'turn_ended', ref: SETUP_REF, costUsd: 0, text: 'Done.' });
		const { context, page } = await openQuiet(CREW_PATH);

		await waitForTitle(page, 'Setup');
		await bigCard(page).getByText(`crew setup status ${FRONT}`).first().waitFor();
		await waitUntil(() => commandsOf('ls_worktrees').length > 0);
		await Bun.sleep(300);
		expect(
			await bigCard(page)
				.getByRole('button', { name: /Checks|Dev servers/ })
				.count(),
		).toBe(0);
		expect(await page.locator('.os-side').count()).toBe(0);
		await context.close();
	});

	it('its install failed after Setup stopped → the button stays, with why and a fix', async () => {
		h.server.crew.failInstall('store-front');
		await reinstall();
		crewRan(`crew setup ${FRONT}`);
		h.server.store.dispatch({ type: 'turn_ended', ref: SETUP_REF, costUsd: 0, text: 'Done.' });
		const { context, page } = await openQuiet(CREW_PATH);

		await bigCard(page).getByRole('button', { name: 'Checks' }).click();
		const failed = sideCard(page, 'Checks').getByRole('region', { name: FRONT });

		await failed.locator('[data-check="install"][data-state="failed"]').waitFor();
		await failed.getByRole('button', { name: 'Ask Setup to fix it' }).click();
		await waitUntil(
			() =>
				h.server.store.state.sessions.setup?.stream.some(
					(item) => item.kind === 'user' && item.text.includes(FRONT),
				) ?? false,
		);
		await context.close();
	});

	it('on a phone a setup opens nothing over the conversation', async () => {
		h.server.store.dispatch({ type: 'turn_started', ref: SETUP_REF });
		crewRan('crew check repo store-front --wait');
		const { context, page } = await openQuiet(CREW_PATH, PHONE);

		await bigCard(page).getByRole('button', { name: 'Checks' }).waitFor();
		await Bun.sleep(600);
		expect(await page.locator('.os-side').count()).toBe(0);
		await context.close();
	});

	const unlist = () => {
		const { order, sessions } = h.server.store.state;

		h.server.store.dispatch({
			type: 'worktrees',
			worktrees: order.flatMap((ref) => {
				const session = sessions[ref];

				return session && ref !== FRONT ? [session] : [];
			}),
		});
	};

	it('a workstream renamed while its session is open → the session closes, and says its new name', async () => {
		const { context, page } = await openQuiet(`/chat/session/${FRONT}`);
		const main = h.server.crew.machines.local?.worktrees.find((each) => each.ref === FRONT);

		await bigCard(page).locator('h2', { hasText: 'store-front' }).waitFor();

		if (main) {
			main.devRunning = false;
		}

		const reply = await h.server.crew.runCrew('local', {
			type: 'rename_workstream',
			ref: FRONT,
			name: 'cart',
		});

		expect(reply).toMatchObject({ kind: 'ran', result: { code: 0 } });
		h.server.store.dispatch({ type: 'worker_exited', ref: FRONT, error: null });
		unlist();
		await page.getByText(/is called store-front\/cart now/).waitFor({ timeout: 10_000 });
		await page.waitForFunction(
			() => !document.querySelector('.os-pane.is-main h2')?.textContent?.includes('store-front'),
		);
		await context.close();
	});

	it('a workstream removed while its session is open → the session closes, and says so', async () => {
		const { context, page } = await openQuiet(`/chat/session/${FRONT}`);

		await bigCard(page).locator('h2', { hasText: 'store-front' }).waitFor();

		// Missing from a list proves nothing: crew still has it.
		h.server.store.dispatch({ type: 'worker_exited', ref: FRONT, error: null });
		unlist();
		await waitUntil(() => commandsOf('show').length > 0);
		await Bun.sleep(300);
		expect(await bigCard(page).locator('h2', { hasText: 'store-front' }).count()).toBe(1);

		await h.server.crew.runCrew('local', { type: 'rm_workstream', ref: FRONT, confirm: true });
		await page
			.getByText(/is no longer in crew, so its session closed/)
			.waitFor({ timeout: 10_000 });
		await page.waitForFunction(
			() => !document.querySelector('.os-pane.is-main h2')?.textContent?.includes('store-front'),
		);
		await context.close();
	});

	it('the first run passed without Claude Code → Setup says what to install, then what it is for', async () => {
		h.server.claude.status = { isInstalled: false, isSignedIn: null };
		// What the server's refused start says (sessions/manager.ts).
		h.server.store.dispatch({
			type: 'worker_exited',
			ref: SETUP_REF,
			error: 'Claude Code is not installed on this machine.',
		});
		const { context, page } = await openQuiet(CREW_PATH);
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
		const { context, page } = await openQuiet(CREW_PATH);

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
		const { context, page } = await openQuiet(CREW_PATH);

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
		const { context, page } = await openQuiet(CREW_PATH, PHONE);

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
		await page.getByRole('button', { name: 'Go back to Setup' }).click();
		await waitForTitle(page, 'Setup');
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
		['/setup/chat', 'Setup'],
		['/setup', 'What you can do'],
	])('%s, a bookmark from Set up → %s', async (path, title) => {
		const { context, page } = await openQuiet(path);

		await waitForTitle(page, title);
		await waitUntil(() => new URL(page.url()).pathname.startsWith('/chat'));
		await context.close();
	});
});
