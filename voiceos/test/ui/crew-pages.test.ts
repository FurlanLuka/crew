// What crew holds, as pages of Chat in a real browser: Workstreams, Repos, a card for each, and the
// forms that add one. The fake crew answers behind /api/crew in crew's own JSON.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { Locator, Page } from 'playwright';
import type { SetupCommand } from '../../src/crew/commands.js';
import { SETUP_REF } from '../../src/shared/machine-ref.js';
import { FRONT } from './os-seed.js';
import {
	bigCard,
	h,
	listOverflow,
	openQuiet,
	registerHarness,
	sessionOf,
	sideCard,
	useFreshServer,
	waitForTitle,
	waitUntil,
} from './voice-os-harness.js';

setDefaultTimeout(20_000);
registerHarness();

const commandsOf = (type: SetupCommand['type']): SetupCommand[] =>
	h.server.crew.calls.filter((call) => call.command.type === type).map((call) => call.command);

const row = (page: Page, id: string) => bigCard(page).locator(`[data-ref="${id}"]`);

const crewBox = (page: Page) => bigCard(page).locator('.os-box textarea');

const openWorkstream = async (page: Page, ref: string) => {
	await waitForTitle(page, 'Workstreams');
	await row(page, ref).getByRole('button', { name: 'Open' }).click();
	const card = sideCard(page, ref.replace(/^vm1:/, ''));

	await card.waitFor({ timeout: 5000 });

	return card;
};

const openFold = (card: Locator, name: string) =>
	card.locator('summary', { hasText: name }).click();

const askRemove = async (card: Locator) => {
	await openFold(card, 'Change or remove');
	await card.getByRole('button', { name: 'Remove…' }).click();
};

const openRepo = async (page: Page, id: string) => {
	await waitForTitle(page, 'Repos');
	await row(page, id).getByRole('button', { name: 'Open' }).click();
	const card = sideCard(page, id.replace(/^vm1:/, ''));

	await card.waitFor({ timeout: 5000 });

	return card;
};

describe('the Workstreams page', () => {
	useFreshServer('test');

	it('every machine’s, by project, what failed marked; one out of reach said, never read', async () => {
		const { context, page } = await openQuiet('/chat/settings');

		await waitForTitle(page, 'Settings');
		await row(page, 'workstreams').getByRole('button', { name: 'Open' }).click();
		await waitForTitle(page, 'Workstreams');
		await waitUntil(() => page.url().endsWith('/chat/workstreams'));
		await row(page, 'store-front/wrk1').waitFor({ timeout: 5000 });

		expect(await row(page, FRONT).innerText()).toContain('Running');
		expect(await row(page, 'store-front/wrk1').locator('.dot.ask').count()).toBe(1);
		expect(await row(page, `vm1:${FRONT}`).innerText()).toContain('studio-mini');
		await bigCard(page).getByText('build-box is offline').waitFor({ timeout: 5000 });
		expect(h.server.crew.calls.some((call) => call.machine === 'vm2')).toBe(false);

		await bigCard(page).getByRole('button', { name: '← Settings' }).click();
		await waitForTitle(page, 'Settings');
		await context.close();
	});

	it('a workstream’s card: its servers with the log of the one that died, one more on a click', async () => {
		const { context, page } = await openQuiet('/chat/workstreams');
		const card = await openWorkstream(page, FRONT);

		await card.getByRole('region', { name: 'api log' }).waitFor({ timeout: 5000 });
		await card.locator('.srv-line[data-server="web"]').click();
		const pane = card.getByRole('region', { name: 'web log' });

		await pane.getByText('GET / 200 4 ms').waitFor({ timeout: 5000 });
		expect(commandsOf('dev_logs')).toContainEqual({
			type: 'dev_logs',
			ref: FRONT,
			server: 'web',
			lines: 200,
		});
		await pane.getByRole('button', { name: 'Close the log' }).click();
		await pane.waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	});

	it('running → Stop and Restart, no Verify; stopped, Verify tries them at once', async () => {
		const { context, page } = await openQuiet('/chat/workstreams');
		const card = await openWorkstream(page, FRONT);
		const actions = card.locator('.srv-card-head button');

		await card.locator('section.srv-card[data-mode="died"]').waitFor();
		expect(await actions.allInnerTexts()).toEqual(['Ask Crew to fix it', 'Stop', 'Restart']);
		await card.getByRole('button', { name: 'Stop', exact: true }).click();
		await card.locator('section.srv-card[data-mode="stopped"]').waitFor({ timeout: 8000 });
		expect(await actions.allInnerTexts()).toEqual(['Start', 'Verify']);
		await card.getByRole('button', { name: 'Verify' }).click();
		await waitUntil(() => commandsOf('verify').length === 1);
		expect(commandsOf('verify')).toEqual([{ type: 'verify', ref: FRONT }]);
		await context.close();
	});

	it('opened → its session first, both folds closed, nothing read for them until one opens', async () => {
		const { context, page } = await openQuiet('/chat/workstreams');
		const card = await openWorkstream(page, FRONT);
		const folds = card.locator('details.fold');

		await card.locator('.srv-line').first().waitFor();
		expect(await card.getByRole('button').nth(1).innerText()).toBe('Open its session');
		expect(await folds.evaluateAll((all) => all.map((fold) => fold.hasAttribute('open')))).toEqual([
			false,
			false,
		]);
		expect(commandsOf('env')).toEqual([]);

		await openFold(card, 'Environment');
		await card.getByText('from store-api (api)').waitFor();
		await card.getByText('set here', { exact: true }).waitFor();
		await context.close();
	});

	it('a check’s failure while every server runs → how it is cleared', async () => {
		const main = h.server.crew.machines.local?.worktrees.find((each) => each.ref === FRONT);

		if (main) {
			main.issues = [
				{ stage: 'smoke', project: 'store-api', server: 'api', reason: 'died', detail: '' },
			];
		}

		h.server.crew.setAnswer('dev_check', [
			{ project: 'store-front', server: 'web', port: 54010, alive: true, listening: true },
			{ project: 'store-api', server: 'api', port: 54012, alive: true, listening: true },
			{ project: 'store-api', server: 'worker', port: 0, alive: true, listening: false },
		]);
		const { context, page } = await openQuiet('/chat/workstreams');
		const card = await openWorkstream(page, FRONT);

		await card.getByText('That is from the last check. They run now').waitFor();
		await context.close();
	});

	it('crew refuses a stop → its line on the card, which stays as it was', async () => {
		h.server.crew.refuseCommand('dev_stop', 'Error: tmux is not answering');
		const { context, page } = await openQuiet('/chat/workstreams');
		const card = await openWorkstream(page, FRONT);

		await card.getByRole('button', { name: 'Stop', exact: true }).click();
		await card.locator('.result-line.bad', { hasText: 'tmux is not answering' }).waitFor();
		expect(await card.locator('.srv-card').getAttribute('data-mode')).toBe('died');
		await context.close();
	});

	it.each([1440, 720, 390])(
		'%i wide, both folds open → nothing cut, nothing sideways',
		async (width) => {
			for (const ref of [FRONT, `vm1:${FRONT}`]) {
				const { context, page } = await openQuiet('/chat/workstreams', { width, height: 800 });

				await waitForTitle(page, 'Workstreams');
				await row(page, ref).locator('.os-row-press').click();
				const card = page.locator('.os-side');

				await card.locator('.srv-line').first().waitFor();
				await openFold(card, 'Environment');
				await card.getByText('from store-api (api)').waitFor();
				await openFold(card, 'Change or remove');
				await Bun.sleep(300);
				expect(await listOverflow(page)).toEqual([]);
				await context.close();
			}
		},
	);

	it('a value half typed → kept while its fold is closed, while crew is read again, and past a Remove… cancelled', async () => {
		const { context, page } = await openQuiet('/chat/workstreams');
		const card = await openWorkstream(page, FRONT);
		const field = card.getByLabel('Variable and value');

		await openFold(card, 'Environment');
		await field.fill('STRIPE_KEY=sk_test_half');
		const reads = commandsOf('ls_overrides').length;

		await waitUntil(() => commandsOf('ls_overrides').length > reads, 8000);
		expect(await field.isVisible()).toBe(true);
		await openFold(card, 'Environment');
		expect(await field.isVisible()).toBe(false);
		await openFold(card, 'Environment');
		await askRemove(card);
		await page
			.getByRole('dialog', { name: `Remove ${FRONT}?` })
			.getByRole('button', { name: 'Cancel' })
			.click();
		await field.waitFor();
		expect(await field.inputValue()).toBe('STRIPE_KEY=sk_test_half');
		await context.close();
	});

	it('its addresses → links on the computer they open on, plain text for another machine’s', async () => {
		const { context, page } = await openQuiet('/chat/workstreams');
		const here = await openWorkstream(page, FRONT);

		await here.locator('a.srv-url').first().waitFor();
		expect(await here.getByText(/These addresses open only on/).count()).toBe(0);

		const there = await openWorkstream(page, `vm1:${FRONT}`);

		await there.getByText('These addresses open only on studio-mini.').waitFor();
		expect(await there.locator('a.srv-url').count()).toBe(0);
		await there.getByRole('button', { name: 'Ask Crew to change that…' }).click();
		await waitForTitle(page, 'Crew');
		expect(await crewBox(page).inputValue()).toBe(
			"Let me open store-front/main's dev servers on studio-mini from this computer",
		);
		await context.close();
	});

	it('a failed install: its log open, Install again re-runs it once', async () => {
		const { context, page } = await openQuiet('/chat/workstreams');
		const card = await openWorkstream(page, 'store-front/wrk1');

		await card.locator('section.srv-card[data-mode="setup-failed"]').waitFor({ timeout: 5000 });
		await card.locator('section.log-pane').getByText('ERR_PNPM').waitFor({ timeout: 5000 });
		await card.getByRole('button', { name: 'Install again' }).click();
		await waitUntil(() => commandsOf('setup_rerun').length === 1);
		expect(commandsOf('setup_rerun')).toEqual([
			{ type: 'setup_rerun', ref: 'store-front/wrk1', projects: ['store-api', 'store-front'] },
		]);
		await context.close();
	});

	it('a server died since it was started → its row says so, not Running', async () => {
		const { context, page } = await openQuiet('/chat/workstreams');
		const setServer = (state: 'running' | 'died') =>
			h.server.store.dispatch({
				type: 'dev_servers',
				ref: FRONT,
				servers: [{ name: 'api', port: 8000, url: null, state, detail: null }],
				isSettled: true,
			});

		setServer('running');
		await row(page, FRONT).getByText('Running').waitFor({ timeout: 5000 });
		setServer('died');
		await row(page, FRONT).getByText('api died').waitFor({ timeout: 5000 });
		expect(await row(page, FRONT).locator('.dot.ask').count()).toBe(1);
		await context.close();
	});

	it('a dev server Crew adds under an open card → listed without opening it again', async () => {
		const { context, page } = await openQuiet('/chat/workstreams');
		const card = await openWorkstream(page, FRONT);

		await card.locator('.srv-line[data-server="web"]').waitFor({ timeout: 5000 });
		await h.server.crew.runCrew('local', {
			type: 'dev_add',
			project: 'store-front',
			name: 'docs',
			port: 3300,
			cmd: 'npm run docs',
		});
		await card.locator('.srv-line[data-server="docs"]').waitFor({ timeout: 10_000 });
		await context.close();
	});

	it('Ask Crew to fix it, double-clicked → asked once', async () => {
		const { context, page } = await openQuiet('/chat/workstreams');
		const card = await openWorkstream(page, 'store-front/wrk1');

		await card.getByRole('button', { name: 'Ask Crew to fix it' }).dblclick();
		await waitForTitle(page, 'Crew');
		const listAsked = () =>
			sessionOf(SETUP_REF).stream.filter(
				(item) => item.kind === 'user' && item.text.startsWith('In store-front/wrk1:'),
			);

		await waitUntil(() => listAsked().length > 0);
		await page.waitForTimeout(500);
		expect(listAsked()).toHaveLength(1);
		await context.close();
	});

	it('Ask Crew to fix it → sent at once to Crew, whose card opens', async () => {
		const { context, page } = await openQuiet('/chat/workstreams');
		const card = await openWorkstream(page, 'store-front/wrk1');

		await card.getByRole('button', { name: 'Ask Crew to fix it' }).click();
		await waitForTitle(page, 'Crew');
		await waitUntil(() =>
			sessionOf(SETUP_REF).stream.some(
				(item) =>
					item.kind === 'user' &&
					item.text.startsWith('In store-front/wrk1:') &&
					item.text.endsWith('Fix it.'),
			),
		);
		expect(await crewBox(page).inputValue()).toBe('');
		await context.close();
	});

	it('a value set for one repo → crew alone gets it: its name is listed, the tab’s session never hears it', async () => {
		const { context, page } = await openQuiet('/chat/workstreams');
		const card = await openWorkstream(page, FRONT);
		const form = card.getByRole('form', { name: 'Set a value for this workstream' });

		await openFold(card, 'Environment');
		await card.locator('[data-override="STORE_API_URL"]').waitFor({ timeout: 5000 });
		await form.getByLabel('Variable and value').fill('STRIPE_KEY=sk_test_hush');
		await form.getByLabel('Which repo').selectOption('store-api');
		await form.getByRole('button', { name: 'Set value' }).click();
		await card.locator('[data-override="store-api.STRIPE_KEY"]').waitFor({ timeout: 5000 });
		expect(commandsOf('add_override')).toEqual([
			{
				type: 'add_override',
				ref: FRONT,
				var: 'store-api.STRIPE_KEY',
				value: 'sk_test_hush',
			},
		]);
		expect(await page.locator('body').innerText()).not.toContain('sk_test_hush');
		expect(JSON.stringify(h.os.received)).not.toContain('sk_test_hush');

		await card.getByRole('button', { name: 'Remove store-api.STRIPE_KEY' }).click();
		await card
			.locator('[data-override="store-api.STRIPE_KEY"]')
			.waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	});

	it.each([
		['none set, as crew says it now', {}],
		['none set, as a crew up to 8.2 says it', null],
	])('its last value removed (%s) → its row goes', async (_, none) => {
		const { context, page } = await openQuiet('/chat/workstreams');
		const card = await openWorkstream(page, FRONT);
		const values = card.locator('[data-override]');

		h.server.crew.setAnswer('ls_overrides', () =>
			commandsOf('rm_override').length > 0 ? none : { STORE_API_URL: 'https://example.com' },
		);
		await openFold(card, 'Environment');
		await card.getByRole('button', { name: 'Remove STORE_API_URL' }).click();
		await values.first().waitFor({ state: 'detached', timeout: 8000 });
		await context.close();
	});

	it('a failed verify, nothing running → the server’s own try is the log', async () => {
		const wrk1 = h.server.crew.machines.local?.worktrees.find(
			(each) => each.ref === 'store-front/wrk1',
		);

		if (!wrk1) {
			throw new Error('no store-front/wrk1 in the fake crew');
		}

		wrk1.issues = (wrk1.issues ?? []).filter((issue) => issue.stage === 'smoke');
		const { context, page } = await openQuiet('/chat/workstreams');
		const card = await openWorkstream(page, 'store-front/wrk1');

		await card
			.locator('section.srv-card[data-mode="verify-failed"] section.log-pane')
			.getByText('web tried by the runner')
			.waitFor({ timeout: 5000 });
		expect(commandsOf('setup_logs')).toContainEqual(
			expect.objectContaining({ ref: 'store-front/wrk1', project: 'store-front', server: 'web' }),
		);
		await context.close();
	});

	it('another machine’s removed → asked and removed there, this Mac’s of that name stays', async () => {
		const { context, page } = await openQuiet('/chat/workstreams');
		const card = await openWorkstream(page, `vm1:${FRONT}`);

		await askRemove(card);
		await page
			.getByRole('dialog', { name: `Remove ${FRONT} from studio-mini?` })
			.getByRole('button', { name: 'Remove workstream' })
			.click();
		await row(page, `vm1:${FRONT}`).waitFor({ state: 'detached', timeout: 8000 });
		const removals = h.server.crew.calls.filter((call) =>
			call.command.type.startsWith('rm_workstream'),
		);

		expect(removals.map((call) => [call.machine, call.command.type])).toEqual([
			['vm1', 'rm_workstream_dry_run'],
			['vm1', 'rm_workstream'],
		]);
		expect(await row(page, FRONT).count()).toBe(1);
		await context.close();
	});

	it('Remove says what it costs first; Cancel keeps it; confirmed, it is gone from the list', async () => {
		const { context, page } = await openQuiet('/chat/workstreams');
		const card = await openWorkstream(page, 'store-front/wrk1');
		const confirm = page.getByRole('dialog', { name: 'Remove store-front/wrk1?' });

		await askRemove(card);
		await confirm
			.getByText('2 uncommitted files · 1 commit not on its base')
			.waitFor({ timeout: 5000 });
		expect(await confirm.getByText('2 open tasks').count()).toBe(1);
		expect(await card.locator('.srv-card').isVisible()).toBe(false);
		await confirm.getByRole('button', { name: 'Cancel' }).click();
		expect(commandsOf('rm_workstream')).toEqual([]);
		await card.locator('.srv-line').first().waitFor();

		await card.getByRole('button', { name: 'Remove…' }).click();
		await confirm.getByRole('button', { name: 'Remove workstream' }).click();
		await card.waitFor({ state: 'detached', timeout: 5000 });
		expect(commandsOf('rm_workstream')).toEqual([
			{ type: 'rm_workstream', ref: 'store-front/wrk1', confirm: true },
		]);
		await row(page, 'store-front/wrk1').waitFor({ state: 'detached', timeout: 8000 });
		await context.close();
	});

	it('Open its session → that session', async () => {
		const { context, page } = await openQuiet('/chat/workstreams');
		const card = await openWorkstream(page, FRONT);

		await card.getByRole('button', { name: 'Open its session' }).click();
		await waitForTitle(page, FRONT);
		await context.close();
	});

	it('a read that fails → what is shown and typed stays, with crew’s reason; never “no workstreams”', async () => {
		const { context, page } = await openQuiet('/chat/workstreams');
		const card = await openWorkstream(page, FRONT);
		const field = card.getByLabel('Variable and value');

		await openFold(card, 'Environment');
		await field.fill('STRIPE_KEY=sk_test_half');
		h.server.crew.refuseCommand('ls_workstreams', 'Error: the disk is full');
		await card.getByText('the disk is full').waitFor();
		await bigCard(page).getByText('the disk is full').first().waitFor();
		expect(await field.inputValue()).toBe('STRIPE_KEY=sk_test_half');
		expect(await row(page, FRONT).count()).toBe(1);
		await context.close();

		// Nothing read yet either: the reason, never an empty crew.
		const fresh = await openQuiet('/chat/workstreams');

		await bigCard(fresh.page).getByText('the disk is full').first().waitFor();
		expect(await bigCard(fresh.page).getByText('No workstreams yet.').count()).toBe(0);
		await fresh.context.close();
	});

	it('the last one of a project → said that the project goes too', async () => {
		const { context, page } = await openQuiet('/chat/workstreams');
		const card = await openWorkstream(page, 'admin/main');

		await askRemove(card);
		await page
			.getByRole('dialog', { name: 'Remove admin/main?' })
			.getByText("It is admin's last workstream, so the project goes with it.")
			.waitFor();
		await context.close();
	});

	it('another machine’s → its commands run there, and what is asked of Crew names it', async () => {
		const { context, page } = await openQuiet('/chat/workstreams');
		const card = await openWorkstream(page, `vm1:${FRONT}`);

		await card.getByRole('button', { name: 'Restart' }).click();
		await waitUntil(() => commandsOf('dev_restart').length === 1);
		expect(h.server.crew.calls.find((call) => call.command.type === 'dev_restart')).toMatchObject({
			machine: 'vm1',
			command: { ref: FRONT },
		});

		await openFold(card, 'Change or remove');
		await card.getByRole('button', { name: 'Rename store-front/main on studio-mini to…' }).click();
		await waitForTitle(page, 'Crew');
		await waitUntil(() => h.server.store.state.sessions.setup !== undefined);
		expect(await crewBox(page).inputValue()).toBe('Rename store-front/main on studio-mini to ');
		await context.close();
	});
});

describe('a new workstream', () => {
	useFreshServer('test');

	it('repos and a name → its project worked out, made, and its own card follows the install', async () => {
		const { context, page } = await openQuiet('/chat/workstreams');

		await waitForTitle(page, 'Workstreams');
		await bigCard(page).getByRole('button', { name: 'New workstream' }).click();
		const form = sideCard(page, 'New workstream');
		const create = form.getByRole('button', { name: 'Create' });

		await form.getByLabel('store-front').waitFor({ timeout: 5000 });
		expect(await create.isDisabled()).toBe(true);
		await form.getByText('Pick the repos to work in.').waitFor();
		await form.getByLabel('store-front').check();
		await form.getByLabel('store-api').check();
		await form.getByText('Give it a name.').waitFor();
		await form.getByRole('textbox', { name: 'Name' }).fill('search');
		expect(await form.getByRole('combobox', { name: /^Project/ }).inputValue()).toBe('store-front');
		await form.getByText('Makes store-front/search and installs it.').waitFor();
		await create.click();

		const card = sideCard(page, 'store-front/search');

		await card.waitFor({ timeout: 5000 });
		expect(commandsOf('add_workstream')).toEqual([
			{
				type: 'add_workstream',
				ref: 'store-front/search',
				repos: ['store-front', 'store-api'],
				pull: true,
			},
		]);
		await card.locator('section.srv-card[data-mode="stopped"]').waitFor({ timeout: 15_000 });
		await row(page, 'store-front/search').waitFor({ timeout: 8000 });

		// Made a moment ago, so not active: opening its session starts it.
		await card.getByRole('button', { name: 'Activate its session' }).click();
		await waitForTitle(page, 'store-front/search');
		await waitUntil(() => h.server.store.state.active.includes('store-front/search'));
		await context.close();
	});

	it('crew refuses it → its own line, and what was typed is kept', async () => {
		h.server.crew.refuseCommand('add_workstream', 'Error: store-front/search is there already');
		const { context, page } = await openQuiet('/chat/workstreams');

		await waitForTitle(page, 'Workstreams');
		await bigCard(page).getByRole('button', { name: 'New workstream' }).click();
		const form = sideCard(page, 'New workstream');

		await form.getByRole('combobox', { name: /^Project/ }).fill('shop');
		// A project typed stays, whatever is ticked after.
		await form.getByLabel('store-front').check();
		await form.getByRole('textbox', { name: 'Name' }).fill('search');
		await form.getByRole('button', { name: 'Create' }).click();
		await form.getByText('store-front/search is there already').waitFor({ timeout: 5000 });
		expect(await form.getByRole('textbox', { name: 'Name' }).inputValue()).toBe('search');
		expect(await form.getByRole('combobox', { name: /^Project/ }).inputValue()).toBe('shop');
		await context.close();
	});

	it('on another machine: its own repos to pick, and made there', async () => {
		const { context, page } = await openQuiet('/chat/workstreams');

		await waitForTitle(page, 'Workstreams');
		await bigCard(page).getByRole('button', { name: 'New workstream' }).click();
		const form = sideCard(page, 'New workstream');

		await form.getByLabel('Machine').selectOption('vm1');
		await form.getByLabel('signals').check();
		await form.getByRole('combobox', { name: /^Project/ }).fill('signals');
		await form.getByRole('textbox', { name: 'Name' }).fill('latency');
		await form.getByRole('button', { name: 'Create' }).click();
		await waitUntil(() => commandsOf('add_workstream').length === 1);
		expect(
			h.server.crew.calls.find((call) => call.command.type === 'add_workstream')?.machine,
		).toBe('vm1');
		await context.close();
	});
});

describe('a new workstream on a machine with no repos', () => {
	useFreshServer('test');

	it('Add a repo, and what is asked of Crew, are about that machine', async () => {
		const vm1 = h.server.crew.machines.vm1;

		if (!vm1) {
			throw new Error('no vm1 in the fake crew');
		}

		vm1.projects = [];
		const { context, page } = await openQuiet('/chat/workstreams');

		await waitForTitle(page, 'Workstreams');
		await bigCard(page).getByRole('button', { name: 'New workstream' }).click();
		const form = sideCard(page, 'New workstream');

		await form.getByLabel('Machine').selectOption('vm1');
		await form
			.getByRole('button', { name: 'Make a workstream on studio-mini from the folder' })
			.waitFor();
		await form.getByRole('button', { name: 'Add a repo' }).click();
		const add = sideCard(page, 'Add a repo');

		await add.waitFor({ timeout: 5000 });
		expect(await add.getByLabel('Machine').inputValue()).toBe('vm1');
		await context.close();
	});
});

describe('the Repos page', () => {
	useFreshServer('test');

	it('a value for every workstream → crew alone gets it; its name is listed, never the value', async () => {
		const { context, page } = await openQuiet('/chat/repos');
		const card = await openRepo(page, 'store-api');
		const form = card.getByRole('form', { name: 'Set a value for every workstream' });

		await openFold(card, 'Set a value for every workstream');
		expect(await form.getByRole('button', { name: 'Set value' }).isDisabled()).toBe(true);
		await form.getByLabel('Variable and value').fill('STRIPE_KEY=sk_test_hush=1');
		await form.getByRole('button', { name: 'Set value' }).click();
		await card.getByText('STRIPE_KEY ← a fixed value').waitFor({ timeout: 8000 });
		expect(commandsOf('add_binding')).toEqual([
			{ type: 'add_binding', project: 'store-api', var: 'STRIPE_KEY', value: 'sk_test_hush=1' },
		]);
		expect(await form.getByLabel('Variable and value').inputValue()).toBe('');
		expect(await page.locator('body').innerText()).not.toContain('sk_test_hush');
		expect(JSON.stringify(h.os.received)).not.toContain('sk_test_hush');
		await context.close();
	});

	it('each repo with its servers, a failed check marked; its card says what crew recorded', async () => {
		const { context, page } = await openQuiet('/chat/repos');
		const card = await openRepo(page, 'store-api');

		await card.getByText('make env').waitFor({ timeout: 5000 });
		expect(await row(page, 'store-front').innerText()).toContain('web :3000');
		expect(await row(page, 'store-api').innerText()).toContain('Check failed');
		expect(await card.locator('.fail-steps .bad').innerText()).toBe('install');
		expect(await card.locator('.fail .log').innerText()).toContain('ERR_PNPM_NO_MATCHING_VERSION');
		expect(await card.locator('.os-facts').innerText()).toContain('store-front/main');
		await context.close();
	});

	it('a failed check → its full log here, and Crew to fix it at once', async () => {
		const { context, page } = await openQuiet('/chat/repos');
		const card = await openRepo(page, 'store-api');

		await card.getByRole('button', { name: 'Full log' }).click();
		await card.getByRole('region', { name: "store-api's check log" }).waitFor();
		await waitUntil(() => commandsOf('setup_logs').length > 0);
		expect(commandsOf('setup_logs')[0]).toMatchObject({
			ref: 'check/store-api',
			project: 'store-api',
			lines: 1000,
		});
		await card.getByRole('button', { name: 'Ask Crew to fix it' }).click();
		await waitForTitle(page, 'Crew');
		await waitUntil(() =>
			sessionOf(SETUP_REF).stream.some(
				(item) => item.kind === 'user' && item.text.startsWith('Fix store-api, its check failed:'),
			),
		);
		await context.close();
	});

	it('Check it installs → followed in place to its end', async () => {
		const { context, page } = await openQuiet('/chat/repos');
		const card = await openRepo(page, 'store-front');

		await card.getByText('Not checked yet').waitFor();
		await card.getByRole('button', { name: 'Check it installs' }).click();
		await waitUntil(() => commandsOf('check_project').length === 1);
		await card.getByText('Installs and runs').waitFor({ timeout: 10_000 });
		await card.getByRole('button', { name: 'Check it still installs' }).waitFor();
		await context.close();
	});

	it('Ask Crew rows go into its box to finish, one in place of the other', async () => {
		const { context, page } = await openQuiet('/chat/repos');
		const card = await openRepo(page, 'store-api');

		await card.getByRole('button', { name: /^Change how store-api installs/ }).click();
		await waitForTitle(page, 'Crew');
		expect(await crewBox(page).inputValue()).toBe('Change how store-api installs: ');
		expect(sessionOf(SETUP_REF).stream).toEqual([]);

		await page.getByRole('button', { name: /Back/ }).click();
		await waitForTitle(page, 'Repos');
		await sideCard(page, 'store-api')
			.getByRole('button', { name: 'Remove store-api from crew' })
			.click();
		await waitForTitle(page, 'Crew');
		expect(await crewBox(page).inputValue()).toBe('Remove store-api from crew');
		await context.close();
	});

	it('a folder on another machine → used where it is, there; refused, what was typed stays', async () => {
		h.server.crew.refuseCommand('add_project', 'Error: no git repository at ~/code/billing');
		const { context, page } = await openQuiet('/chat/repos');

		await waitForTitle(page, 'Repos');
		await bigCard(page).getByRole('button', { name: 'Add a repo' }).click();
		const form = sideCard(page, 'Add a repo');

		await form.getByLabel('Machine').selectOption('vm1');
		await form.getByLabel('Git link or folder').fill('~/code/billing');
		await form.getByRole('button', { name: 'Add', exact: true }).click();
		await form.getByText('no git repository at ~/code/billing').waitFor();
		expect(await form.getByLabel('Git link or folder').inputValue()).toBe('~/code/billing');
		expect(h.server.crew.calls.find((call) => call.command.type === 'add_project')).toMatchObject({
			machine: 'vm1',
			command: { type: 'add_project', name: 'billing', path: '~/code/billing' },
		});
		await context.close();
	});

	it('a repo added by its link → its card, with Crew to set it up as the next step', async () => {
		const { context, page } = await openQuiet('/chat/repos');

		await waitForTitle(page, 'Repos');
		await bigCard(page).getByRole('button', { name: 'Add a repo' }).click();
		const form = sideCard(page, 'Add a repo');

		await form.getByLabel('Git link or folder').fill('git@github.com:acme/billing.git');
		expect(await form.getByRole('textbox', { name: 'Name' }).inputValue()).toBe('billing');
		await form.getByRole('button', { name: 'Add', exact: true }).click();
		const card = sideCard(page, 'billing');

		await card.waitFor({ timeout: 5000 });
		expect(commandsOf('add_project')).toEqual([
			{ type: 'add_project', name: 'billing', url: 'git@github.com:acme/billing.git' },
		]);
		await card.getByRole('button', { name: 'Ask Crew to set it up' }).click();
		await waitForTitle(page, 'Crew');
		await waitUntil(() =>
			sessionOf(SETUP_REF).stream.some(
				(item) => item.kind === 'user' && item.text.startsWith('Set up billing:'),
			),
		);
		await context.close();
	});
});

describe('on a phone', () => {
	useFreshServer('test');

	it('Remove… asked → Tab stays in the question; the session button is a full-width one', async () => {
		const { context, page } = await openQuiet('/chat/workstreams', { width: 390, height: 844 });

		await waitForTitle(page, 'Workstreams');
		await row(page, FRONT).locator('.os-row-press').click();
		const card = page.locator('.os-side');
		const open = card.getByRole('button', { name: 'Open its session' });

		await open.waitFor();
		await Bun.sleep(400);
		expect((await open.boundingBox())?.width ?? 0).toBeGreaterThan(300);

		await askRemove(card);
		const confirm = page.getByRole('dialog', { name: `Remove ${FRONT}?` });

		await confirm.getByRole('button', { name: 'Remove workstream' }).waitFor();

		for (let press = 0; press < 6; press++) {
			await page.keyboard.press(press < 3 ? 'Tab' : 'Shift+Tab');
			expect(
				await page.evaluate(() => {
					const at = document.activeElement;

					return at?.closest('.os-side') !== null && at?.checkVisibility() === true;
				}),
			).toBe(true);
		}

		await context.close();
	});

	it.each(['/chat/workstreams', '/chat/repos', '/chat/settings', '/chat/session/setup'])(
		'%s fits 390 wide, its card up from the bottom: nothing scrolls sideways',
		async (path) => {
			const { context, page } = await openQuiet(path, { width: 390, height: 844 });

			await bigCard(page).locator('h2').waitFor({ timeout: 5000 });
			await Bun.sleep(400);
			expect(await listOverflow(page)).toEqual([]);

			const first = bigCard(page).locator('.os-list-row .os-row-press').first();

			if (path === '/chat/workstreams' || path === '/chat/repos') {
				await first.click();
				await page.locator('.os-side').waitFor({ timeout: 5000 });
				await Bun.sleep(400);
				expect(await listOverflow(page)).toEqual([]);

				for (const fold of await page.locator('.os-side details.fold > summary').all()) {
					await fold.click();
				}

				await Bun.sleep(300);
				expect(await listOverflow(page)).toEqual([]);
			}

			await context.close();
		},
	);

	it.each([
		['machines', 'Machines'],
		['backups', 'Backups'],
		['network', 'Addresses and proxy'],
		['disk', 'Disk'],
		['uninstall', 'Uninstall crew'],
	])('the %s setting fits 390 wide', async (id, title) => {
		const { context, page } = await openQuiet('/chat/settings', { width: 390, height: 844 });

		await waitForTitle(page, 'Settings');
		await row(page, id).locator('.os-row-press').click();
		await page.getByText(title).last().waitFor();
		await page.locator('.os-side').waitFor();
		await Bun.sleep(400);
		expect(await listOverflow(page)).toEqual([]);
		await context.close();
	});
});
