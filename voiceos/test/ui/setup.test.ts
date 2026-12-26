// Set up in a real browser: the real page and gateway, a store the test drives, and the fake crew
// (crew's own JSON shapes from voiceos/testdata/) behind /api/crew.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from 'playwright';
import type { SetupCommand } from '../../src/crew/commands.js';
import { configureLog } from '../../src/log.js';
import { createWorktree, type PageServer, startPageServer } from './page-server.js';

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

const open = async (
	path: string,
	viewport = { width: 1280, height: 900 },
	storage: Record<string, string> = {},
): Promise<{ context: BrowserContext; page: Page }> => {
	const context = await browser.newContext({ viewport, reducedMotion: 'reduce' });

	if (Object.keys(storage).length) {
		await context.addInitScript((entries) => {
			for (const [key, value] of Object.entries(entries)) {
				localStorage.setItem(key, value);
			}
		}, storage);
	}

	const page = await context.newPage();
	page.on('pageerror', (error) => pageErrors.push(error.message));
	await page.goto(server.loginUrl());
	await page.goto(server.url(path));

	return { context, page };
};

const commandsOf = (type: SetupCommand['type']): SetupCommand[] =>
	server.crew.calls.filter((call) => call.command.type === type).map((call) => call.command);

beforeAll(async () => {
	configureLog({ quiet: true });
	server = startPageServer({ runMs: 600, remotes: ['vm1'] });
	server.store.dispatch({
		type: 'worktrees',
		worktrees: [createWorktree('setup', true), createWorktree('store-front/main')],
	});
	browser = await chromium.launch();
});

beforeEach(() => {
	server.crew.reset('golden');
	server.crew.calls.length = 0;
	server.latency.worktreesMs = 0;
	// Set up as it is past the first run; the first run's own tests turn it back.
	server.store.dispatch({ type: 'set_onboarded', onboarded: true });
});

afterEach(() => {
	expect(pageErrors.splice(0)).toEqual([]);
});

afterAll(async () => {
	await browser?.close();
	server?.stop();
});

describe('the board', () => {
	it("a machine's repos with their state, the problems strip above, its workstreams grouped by project", async () => {
		const { context, page } = await open('/setup/repos');
		const table = page.locator('.matrix');
		await table.locator('tr[data-project="store-api"]').waitFor({ timeout: 5000 });

		expect(await page.locator('h1').innerText()).toBe('This Mac');
		// Failures only: signals has no dev servers, and that is a whole repo, not a problem.
		expect(await page.locator('.problem').allInnerTexts()).toEqual([
			expect.stringContaining('store-front/wrk1'),
			expect.stringContaining('store-api'),
		]);
		expect(
			(await table.locator('tr[data-project="store-api"]').innerText()).toLowerCase(),
		).toContain('check failed');
		const signals = table.locator('tr[data-project="signals"]');
		await signals.getByRole('button', { name: 'Check', exact: true }).waitFor({ timeout: 5000 });
		const board = (await page.locator('section[aria-label="Board"]').innerText()).toLowerCase();

		for (const words of ['not set up', 'set up yet', 'dev servers yet', 'no dev servers']) {
			expect(board).not.toContain(words);
		}

		// Counted as Home counts them: the chat project's plain sessions are not a project's.
		expect(await page.locator('.lead').innerText()).toBe(
			'3 workstreams in 2 projects, over 3 repos. 2 things need you.',
		);
		expect(await signals.getByRole('button', { name: /Set up/ }).count()).toBe(0);
		// The workstreams column: the first one, "+N" for the rest, every one in the title.
		const members = table.locator('tr[data-project="store-front"] td.m').nth(1);
		expect(await members.innerText()).toBe('store-front/main +2');
		expect(await members.getAttribute('title')).toBe(
			'store-front/main, store-front/wrk1, admin/main',
		);

		await page.getByRole('tab', { name: 'Workstreams' }).click();
		await page.waitForURL((url) => url.pathname === '/setup');
		const group = page.locator('tbody[data-project="store-front"]');
		await group.waitFor({ timeout: 5000 });
		expect(await group.locator('tr.grp').innerText()).toContain('2 workstreams');
		const broken = group.locator('tr[data-workstream="store-front/wrk1"]');
		expect(await broken.locator('td').nth(1).innerText()).toBe('store-front · store-api');
		expect(await broken.locator('.tag.crit').innerText()).toBe('2 issues');
		const main = group.locator('tr[data-workstream="store-front/main"]');
		expect(await main.locator('.tag').allInnerTexts()).toEqual(['ready', '3 servers running']);
		// Plain sessions (crew's chat project) are Chat's: never a project here, never "+ new".
		expect(await page.locator('tbody[data-project="chat"]').count()).toBe(0);
		expect(await page.locator('tr[data-workstream="chat/3fa9c1"]').count()).toBe(0);
		expect(await page.getByRole('button', { name: 'New workstream', exact: true }).count()).toBe(1);
		await context.close();
	}, 20_000);

	it('every row is one line, at 1440 and 1024: a long install, four servers, four workstreams', async () => {
		const local = server.crew.machines.local;

		if (!local) {
			throw new Error('no local machine in the fake crew');
		}

		local.projects.push({
			name: 'checkout-api-with-a-rather-long-name',
			path: '/Users/dev/code/checkout-api',
			setup:
				'pnpm install --frozen-lockfile && pnpm --filter @store/checkout-api run codegen && pnpm build:deps',
			dev_servers: [
				{ name: 'api', port: 4100, command: 'pnpm dev' },
				{ name: 'worker', port: 4101, command: 'pnpm worker' },
				{ name: 'webhooks', port: 4102, command: 'pnpm webhooks' },
				{ name: 'scheduler', port: 4103, command: 'pnpm scheduler' },
			],
			remote: 'git@github.com:example/checkout-api.git',
		});
		local.workspaces.push({ name: 'payments', projects: [], worktrees: ['main'] });
		local.worktrees.push({
			ref: 'payments/main',
			repos: [],
			devRunning: false,
			sizeBytes: 0,
			overrides: {},
			issues: [],
			run: null,
		});

		for (const worktree of local.worktrees) {
			worktree.repos.push({ name: 'checkout-api-with-a-rather-long-name', mode: 'worktree' });
		}

		for (const viewport of [
			{ width: 1440, height: 900 },
			{ width: 1024, height: 768 },
		]) {
			const { context, page } = await open('/setup/repos', viewport);
			const table = page.locator('.matrix');
			const long = table.locator('tr[data-project="checkout-api-with-a-rather-long-name"]');
			await long.getByRole('button', { name: 'Check', exact: true }).waitFor({ timeout: 5000 });
			await table.locator('tr[data-project="store-api"] .chip.ask').waitFor({ timeout: 5000 });

			expect(await long.locator('td').nth(2).innerText()).toBe('api :4100 · worker :4101 +2');
			expect(await long.locator('td').nth(3).innerText()).toBe('store-front/main +3');
			const heights = await table
				.locator('tbody tr')
				.evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height));
			// A one-line row: what the plainest project (signals) takes.
			const oneLine = await table
				.locator('tr[data-project="signals"]')
				.evaluate((row) => row.getBoundingClientRect().height);

			expect(heights.map((height) => Math.round(height))).toEqual(
				heights.map(() => Math.round(oneLine)),
			);
			expect(oneLine).toBeLessThan(56);

			await page.getByRole('tab', { name: 'Workstreams' }).click();
			await page.locator('tr[data-workstream="payments/main"]').waitFor({ timeout: 5000 });
			const workstreamHeights = await table
				.locator('tbody tr.row-link')
				.evaluateAll((rows) => rows.map((row) => Math.round(row.getBoundingClientRect().height)));

			expect(new Set(workstreamHeights).size).toBe(1);
			await context.close();
		}
	}, 30_000);

	it('a whole row opens its page; a control inside it does only its own thing', async () => {
		const { context, page } = await open('/setup/repos');
		const row = page.locator('tr[data-project="store-front"]');
		await row.waitFor({ timeout: 5000 });

		await row.locator('td').nth(1).click();
		await page.waitForURL('**/setup/repo/store-front');
		await page.goBack();
		await page
			.locator('tr[data-project="signals"]')
			.getByRole('button', { name: 'Check', exact: true })
			.click();
		await page.waitForURL('**/setup/repo/signals/check');

		await page.goto(server.url('/setup'));
		await page.locator('tr[data-workstream="admin/main"] td').nth(1).click();
		await page.waitForURL('**/setup/workstream/admin/main');
		await page.goBack();
		// A project's "+ new": a new workstream in that project.
		await page.getByRole('button', { name: 'New workstream in admin' }).click();
		await page.waitForURL('**/setup/workstreams/new/admin');
		expect(await page.getByLabel('Project').inputValue()).toBe('admin');
		await context.close();
	}, 20_000);

	it('every select: no native arrow, a chevron 12px in from the right, the text clear of it', async () => {
		const styleOf = (page: Page) =>
			page.locator('select').evaluateAll((selects) =>
				selects.map((select) => {
					const style = getComputedStyle(select);

					return {
						appearance: style.appearance,
						paddingRight: style.paddingRight,
						position: style.backgroundPosition,
						hasChevron: style.backgroundImage.startsWith('url('),
					};
				}),
			);
		const want = {
			appearance: 'none',
			paddingRight: '32px',
			position: 'calc(100% - 12px) 50%',
			hasChevron: true,
		};

		for (const path of ['/setup/repo/store-front/edit', '/setup/workstream/store-front/main']) {
			const { context, page } = await open(path);
			await page.locator('select').first().waitFor({ timeout: 5000 });
			const styles = await styleOf(page);

			expect(styles.length).toBeGreaterThan(0);
			expect(styles).toEqual(styles.map(() => want));
			await context.close();
		}
	}, 20_000);

	it("the machine picker: every machine, another one's problems said in the menu", async () => {
		server.store.dispatch({
			type: 'machines',
			machines: [{ id: 'vm1', host: 'dev@vm1', name: 'Build box' }],
		});
		server.store.dispatch({ type: 'machine_resynced', id: 'vm1', inputs: [] });
		const { context, page } = await open('/setup');
		await page.getByRole('button', { name: 'Machine: This Mac' }).click();
		const menu = page.getByRole('menu');

		await menu
			.getByRole('menuitemradio', { name: /Build box/ })
			.getByText('SSH · 2 need you')
			.waitFor({ timeout: 5000 });
		await menu.getByRole('menuitemradio', { name: /Build box/ }).click();
		await page.waitForURL('**/setup?on=vm1');
		expect(await page.locator('h1').innerText()).toBe('Build box');
		await waitUntil(() => server.crew.calls.some((call) => call.machine === 'vm1'));
		server.store.dispatch({ type: 'machines', machines: [] });
		await context.close();
	}, 20_000);

	it('Fix with Claude while setup is busy → "Setup is busy": Queue it sends it to the setup session', async () => {
		server.store.dispatch({ type: 'send', ref: 'setup', text: 'check this machine' });
		await waitUntil(() => server.store.state.sessions.setup?.status === 'running');
		const { context, page } = await open('/setup');
		await page
			.locator('.problem', { hasText: 'store-front/wrk1' })
			.getByRole('button', { name: 'Fix with Claude' })
			.click();
		const dialog = page.getByRole('dialog', { name: 'Setup is busy' });
		await dialog.getByText('store-front/wrk1').waitFor({ timeout: 5000 });

		const before = server.received.length;
		await dialog.getByRole('button', { name: 'Queue it' }).click();
		await waitUntil(() =>
			server.received.slice(before).some((entry) => entry.type === 'send' && entry.ref === 'setup'),
		);
		server.store.dispatch({ type: 'turn_ended', ref: 'setup', costUsd: 0, text: '' });
		await context.close();
	}, 20_000);
});

describe('a project', () => {
	it('the form: a server renamed in place, a new one added; Save runs exactly those and the check decides', async () => {
		const { context, page } = await open('/setup/repo/store-api/edit');
		const row = page.locator('.srv-row[data-server="api"]');
		await row.waitFor({ timeout: 5000 });

		await row.getByLabel('name').fill('http');
		await page.getByRole('button', { name: '+ Add server' }).click();
		const added = page.locator('.srv-row[data-server="new"]');
		await added.getByLabel('name').fill('cron');
		await added.getByLabel('command').fill('make cron');
		expect(commandsOf('dev_add')).toEqual([]);

		await page.getByRole('button', { name: 'Save and check' }).click();
		await page.waitForURL('**/setup/repo/store-api/check');
		await page.getByText('store-api is ready.').waitFor({ timeout: 10_000 });
		expect(commandsOf('dev_add')).toEqual([
			{
				type: 'dev_add',
				project: 'store-api',
				name: 'http',
				cmd: 'make dev',
				rename: 'api',
				port: 4000,
			},
			{ type: 'dev_add', project: 'store-api', name: 'cron', cmd: 'make cron' },
		]);
		expect(commandsOf('check_project')).toEqual([{ type: 'check_project', project: 'store-api' }]);
		// store-api is in store-front already: no "Put it in a workspace".
		expect(await page.getByRole('button', { name: 'Put it in a workspace' }).count()).toBe(0);
		await context.close();
	}, 30_000);

	it('the check page: title and lead outside, the steps in one box', async () => {
		const { context, page } = await open('/setup/repo/store-front/check');
		const box = page.locator('.progress-box');
		await box.locator('.pg[data-state="wait"]').first().waitFor({ timeout: 5000 });

		const layout = await page.evaluate(() => {
			const section = document.querySelector('section[aria-label="Checking store-front"]');

			return {
				outside: [...(section?.children ?? [])].map((child) => child.className),
				rowCells: document.querySelector('.progress-box .pg')?.children.length,
			};
		});
		expect(layout).toEqual({
			outside: ['head-row', 'box progress-box'],
			rowCells: 3,
		});
		expect(commandsOf('check_project')).toEqual([
			{ type: 'check_project', project: 'store-front' },
		]);
		await page.getByText('store-front is ready.').waitFor({ timeout: 10_000 });
		expect(await box.locator('.pg[data-state="ok"]').count()).toBeGreaterThan(1);
		await context.close();
	}, 20_000);

	it('never checked → "Check", not "Check again"', async () => {
		const { context, page } = await open('/setup/repo/store-front');
		await page.getByText('Not checked yet').waitFor({ timeout: 5000 });

		expect(await page.getByRole('button', { name: 'Check', exact: true }).count()).toBe(1);
		expect(await page.getByRole('button', { name: 'Check again' }).count()).toBe(0);
		await context.close();
	}, 20_000);

	it('what crew recorded, one line per fact, long values cut with the whole in the title; no .env suggestions', async () => {
		const project = server.crew.machines.local?.projects.find((row) => row.name === 'store-front');

		if (!project) {
			throw new Error('no store-front in the fake crew');
		}

		project.setup = `pnpm install --frozen-lockfile && ${'pnpm run codegen && '.repeat(6)}pnpm build`;
		project.env_cmd = `op inject -i .env.template -o .env --account ${'x'.repeat(80)}`;
		project.dev_servers = [
			...(project.dev_servers ?? []),
			{ name: 'storybook', port: 6006, command: `pnpm storybook --ci ${'--flag '.repeat(30)}` },
		];
		project.bindings = [
			...(project.bindings ?? []),
			{ var: 'PUBLIC_ASSETS_URL', value: `https://cdn.example.com/${'assets/'.repeat(30)}` },
		];

		for (const viewport of [
			{ width: 1440, height: 900 },
			{ width: 1024, height: 768 },
		]) {
			const { context, page } = await open('/setup/repo/store-front', viewport);
			const facts = page.locator('table[aria-label="What crew recorded"]');
			await facts.locator('tr[data-fact="install"]').waitFor({ timeout: 5000 });

			expect(await facts.locator('th').allInnerTexts()).toEqual([
				'Install',
				'Env command',
				'Dev server',
				'Dev server',
				'Environment',
				'Environment',
				'Environment',
				'Workstreams',
				'Source',
				'Path',
			]);
			expect(await facts.locator('tr[data-fact="install"] td').getAttribute('title')).toBe(
				project.setup,
			);
			const heights = await facts
				.locator('tr')
				.evaluateAll((rows) => rows.map((row) => Math.round(row.getBoundingClientRect().height)));

			expect(new Set(heights).size).toBe(1);
			expect(heights[0]).toBeLessThan(56);
			expect(await page.getByText('Found in .env').count()).toBe(0);
			expect(await page.getByRole('button', { name: 'Add all' }).count()).toBe(0);
			await context.close();
		}

		const { context, page } = await open('/setup/repo/store-front/edit');
		await page.getByPlaceholder('API_URL').waitFor({ timeout: 5000 });
		expect(await page.getByText('Found in .env').count()).toBe(0);
		expect(await page.getByRole('button', { name: 'Use' }).count()).toBe(0);
		expect(commandsOf('add_binding_scan')).toEqual([]);
		await context.close();
	}, 30_000);

	it("the Environment editor: a live preview of what each worktree gets, and crew's own error for a bad template", async () => {
		const { context, page } = await open('/setup/repo/store-front/edit');
		await page.getByPlaceholder('API_URL').fill('API_URL');
		const preview = page.locator('.preview');

		await preview.getByText('in store-front/main: API_URL=').waitFor({ timeout: 5000 });
		expect(await preview.innerText()).toContain('http://localhost:54012');
		expect(await preview.innerText()).toContain('store-api is not in this workspace');
		await context.close();
	}, 20_000);

	it('a failed check → the failure block with its steps, the log and the ways out', async () => {
		const { context, page } = await open('/setup/repo/store-api');
		const fail = page.locator('.fail');
		await fail.getByText('Check failed').waitFor({ timeout: 5000 });

		expect(await fail.locator('.fail-steps .bad').innerText()).toBe('install');
		expect(await fail.locator('.log').innerText()).toContain('ERR_PNPM_NO_MATCHING_VERSION');

		for (const name of ['Fix with Claude', 'Edit setup', 'Check again', 'Full log']) {
			expect(await fail.getByRole('button', { name }).count()).toBe(1);
		}

		await fail.getByRole('button', { name: 'Full log' }).click();
		const full = page.locator('section[aria-label="Repo store-api"] > pre.log');
		await full.getByText('ERR_PNPM_NO_MATCHING_VERSION').waitFor({ timeout: 5000 });
		expect(await full.innerText()).toContain('✓ checkout 0.9s');

		await context.close();
	}, 20_000);
});

describe('workstreams', () => {
	it('new workstream: the repos ticked with their bases, then its page follows the install read from crew until it is done', async () => {
		const { context, page } = await open('/setup/workstreams/new/store-front');
		const front = page.locator('.pick[data-repo="store-front"]');
		await front.getByText('base main, 3 behind origin').waitFor({ timeout: 5000 });
		expect(await page.getByLabel('Project').inputValue()).toBe('store-front');
		await page.getByLabel('Name', { exact: true }).fill('search');
		await front.getByRole('checkbox').check();
		await page.locator('.pick[data-repo="store-api"]').getByRole('checkbox').check();

		await page.getByRole('button', { name: 'Create workstream' }).click();
		await page.waitForURL((url) => url.pathname === '/setup/workstream/store-front/search');
		expect(commandsOf('add_workstream')).toEqual([
			{
				type: 'add_workstream',
				ref: 'store-front/search',
				repos: ['store-front', 'store-api'],
				pull: true,
			},
		]);
		await page.locator('section.srv-card[data-mode="stopped"]').waitFor({ timeout: 15_000 });
		expect(commandsOf('setup_status').length).toBeGreaterThan(0);
		expect(await page.locator('.repo-row[data-repo]').count()).toBe(2);
		await context.close();
	}, 30_000);

	it('like another: its repos shown, nothing to tick; a new project by name; a folder', async () => {
		const { context, page } = await open('/setup/workstream/store-front/main/duplicate');
		await page.getByRole('radio', { name: /Like main/ }).waitFor({ timeout: 5000 });
		expect(await page.getByRole('radio', { name: /Like main/ }).isChecked()).toBe(true);
		expect(await page.locator('.pick[data-repo="signals"]').getByRole('checkbox').isChecked()).toBe(
			true,
		);
		expect(await page.locator('.pick[data-repo="signals"] select').inputValue()).toBe('direct');
		await page.getByLabel('Name', { exact: true }).fill('latency');
		await page.getByRole('button', { name: 'Create workstream' }).click();
		await page.waitForURL('**/setup/workstream/store-front/latency');
		expect(commandsOf('add_workstream')).toEqual([
			{ type: 'add_workstream', ref: 'store-front/latency', like: 'store-front/main', pull: true },
		]);

		await page.goto(server.url('/setup/workstreams/new'));
		// crew's chat project (plain sessions, a reserved name) is never offered, nor the default.
		// The picker by role: until crew's projects arrive it sits on "New project…" and shows the
		// "New project" box, which a label match also finds.
		const projectPicker = page.getByRole('combobox', { name: /^Project/ });
		await projectPicker.waitFor({ timeout: 5000 });
		await projectPicker.locator('option').nth(1).waitFor({ state: 'attached', timeout: 5000 });
		expect(await projectPicker.locator('option').allInnerTexts()).not.toContain('chat');
		expect(await projectPicker.inputValue()).not.toBe('chat');
		await projectPicker.selectOption({ label: 'New project…' });
		await page.getByLabel('New project', { exact: true }).fill('notes');
		await page.getByLabel('Name', { exact: true }).fill('research');
		await page.getByRole('radio', { name: /A folder/ }).check();
		await page.getByPlaceholder('~/notes').fill('~/notes');
		await page.getByRole('button', { name: 'Create workstream' }).click();
		await page.waitForURL('**/setup/workstream/notes/research');
		expect(commandsOf('add_workstream').at(-1)).toEqual({
			type: 'add_workstream',
			ref: 'notes/research',
			dir: '~/notes',
		});
		await page.locator('.facts', { hasText: '~/notes' }).waitFor({ timeout: 5000 });
		await context.close();
	}, 30_000);

	it('removal asks first, with what it costs and the tasks it closes; confirming runs crew rm workstream', async () => {
		const { context, page } = await open('/setup/workstream/store-front/wrk1');
		await page.getByRole('button', { name: 'Remove', exact: true }).click({ timeout: 5000 });
		const confirm = page.getByRole('dialog', { name: 'Remove store-front/wrk1?' });

		await confirm
			.getByText('2 uncommitted files · 1 commit not on its base')
			.waitFor({ timeout: 5000 });
		expect(await confirm.getByText('2 open tasks').count()).toBe(1);
		await Bun.sleep(300);
		expect(commandsOf('rm_workstream_dry_run')).toHaveLength(1);
		expect(commandsOf('rm_workstream')).toEqual([]);

		await confirm.getByRole('button', { name: 'Remove workstream' }).click();
		await page.waitForURL((url) => url.pathname === '/setup');
		expect(commandsOf('rm_workstream')).toEqual([
			{ type: 'rm_workstream', ref: 'store-front/wrk1', confirm: true },
		]);
		await page.locator('tr[data-workstream="store-front/main"]').waitFor({ timeout: 5000 });
		expect(await page.locator('tr[data-workstream="store-front/wrk1"]').count()).toBe(0);
		await context.close();
	}, 20_000);

	it('a repo out: its cost first, then crew rm repo; one in from the pool: crew add repo', async () => {
		const { context, page } = await open('/setup/workstream/store-front/main');
		const api = page.locator('.repo-row[data-repo="store-api"]');
		await api.getByRole('button', { name: 'Remove store-api from store-front/main' }).click({
			timeout: 5000,
		});
		const confirm = page.getByRole('dialog', { name: 'Take store-api out of store-front/main?' });
		await confirm.getByText('1 uncommitted file').waitFor({ timeout: 5000 });
		expect(commandsOf('rm_repo')).toEqual([]);
		await confirm.getByRole('button', { name: 'Take it out' }).click();
		await waitUntil(() => commandsOf('rm_repo').length === 1);
		expect(commandsOf('rm_repo')).toEqual([
			{ type: 'rm_repo', ref: 'store-front/main', repo: 'store-api', confirm: true },
		]);
		await api.waitFor({ state: 'detached', timeout: 5000 });

		await page.getByLabel('Repo to add').selectOption('store-api');
		await page.locator('.repo-row.add').getByRole('button', { name: 'Add' }).click();
		await waitUntil(() => commandsOf('add_repo').length === 1);
		expect(commandsOf('add_repo')).toEqual([
			{ type: 'add_repo', ref: 'store-front/main', repos: ['store-api'] },
		]);
		await api.waitFor({ timeout: 5000 });
		await context.close();
	}, 20_000);

	it('Environment, one card: values set for this worktree say what they replace; the form sets one for a project', async () => {
		const { context, page } = await open('/setup/workstream/store-front/main');
		const card = page.locator('.env-card');
		const form = card.getByRole('form', { name: 'Set a value for this workstream' });
		await form.waitFor({ timeout: 5000 });
		const override = card.locator('[data-override="STORE_API_URL"]');
		await override.waitFor({ timeout: 5000 });

		expect(await override.innerText()).toContain('set for this workstream');
		expect(await override.innerText()).toContain(
			"instead of store-front's value: store-api api's URL",
		);
		expect(await card.locator('details.env-all summary').innerText()).toContain(
			'What each server gets',
		);
		expect(await page.locator('.label', { hasText: 'Environment' }).count()).toBe(1);
		expect((await page.locator('section.page').innerText()).toLowerCase()).not.toContain('pinned');

		await form.getByLabel('Variable and value').fill('STRIPE_KEY=sk_test_1');
		await form.getByLabel('Which project').selectOption('store-api');
		await form.getByRole('button', { name: 'Set value' }).click();
		await waitUntil(() => commandsOf('add_override').length === 1);
		expect(commandsOf('add_override')).toEqual([
			{
				type: 'add_override',
				ref: 'store-front/main',
				var: 'store-api.STRIPE_KEY',
				value: 'sk_test_1',
			},
		]);
		expect(server.crew.calls.find((call) => call.command.type === 'add_override')?.machine).toBe(
			'local',
		);
		await context.close();
	}, 20_000);

	it('the header: its name and state; Open in Chat, New like this, Rename, Remove; server actions in the servers card', async () => {
		const { context, page } = await open('/setup/workstream/store-front/main');
		const title = page.locator('.title-row');
		await title.locator('.tag.good').waitFor({ timeout: 5000 });

		expect(await title.locator('h1').innerText()).toBe('main');
		expect(await page.locator('.head-row .lead').innerText()).toContain(
			'In store-front, on This Mac · 3 repos',
		);
		expect(await page.locator('.ws-actions button').allInnerTexts()).toEqual([
			'Open in Chat',
			'New like this',
			'Rename',
			'Remove',
		]);
		// store-api's api died (crew's dev check says so): Fix with Claude leads.
		const servers = page.locator('section.srv-card[data-mode="died"]');
		await servers.waitFor({ timeout: 5000 });

		expect(await servers.locator('.srv-card-head button').allInnerTexts()).toEqual([
			'Fix with Claude',
			'Stop',
			'Restart',
			'Verify',
		]);

		await page.getByRole('button', { name: 'Rename' }).click();
		await page.waitForURL('**/setup/workstream/store-front/main/rename');
		await page.getByLabel('New name').fill('checkout');
		await page.getByRole('button', { name: 'Rename' }).click();
		await waitUntil(() => commandsOf('rename_workstream').length === 1);
		// Its servers run: crew refuses, and says why.
		await page.locator('.result-line.bad').waitFor({ timeout: 5000 });
		expect(commandsOf('rename_workstream')).toEqual([
			{ type: 'rename_workstream', ref: 'store-front/main', name: 'checkout' },
		]);
		await page.goBack();
		await page.getByRole('button', { name: 'New like this' }).click();
		await page.waitForURL('**/setup/workstream/store-front/main/duplicate');
		await context.close();
	}, 20_000);

	it("a server's line opens its log beside the list: crew's clean lines, as text", async () => {
		const { context, page } = await open('/setup/workstream/store-front/main');
		// The server that died opens by itself.
		await page.getByRole('region', { name: 'api log' }).waitFor({ timeout: 5000 });
		await page.locator('.srv-line[data-server="web"]').click({ timeout: 5000 });
		const pane = page.getByRole('region', { name: 'web log' });
		await pane.getByText('GET / 200 4 ms').waitFor({ timeout: 5000 });

		expect(await pane.locator('.log-pane-lines').innerText()).toBe(
			'$ web\nlistening\nGET / 200 4 ms',
		);
		expect(commandsOf('dev_logs')).toContainEqual({
			type: 'dev_logs',
			ref: 'store-front/main',
			server: 'web',
			lines: 200,
		});

		await pane.getByRole('button', { name: 'Close the log' }).click();
		await pane.waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	}, 20_000);

	it('Verify on running servers asks first: Stop and verify runs dev stop, then verify; Cancel runs nothing', async () => {
		const { context, page } = await open('/setup/workstream/store-front/main');
		const card = page.locator('section.srv-card[data-mode="died"]');
		await card.getByRole('button', { name: 'Verify' }).click({ timeout: 5000 });
		const confirm = card.locator('.srv-confirm');
		await confirm.waitFor({ timeout: 5000 });

		await confirm.getByRole('button', { name: 'Cancel' }).click();
		await confirm.waitFor({ state: 'detached', timeout: 5000 });
		await Bun.sleep(200);
		expect([...commandsOf('dev_stop'), ...commandsOf('verify')]).toEqual([]);

		await card.getByRole('button', { name: 'Verify' }).click();
		await confirm.getByRole('button', { name: 'Stop and verify' }).click();
		await waitUntil(() => commandsOf('verify').length === 1);
		expect(
			server.crew.calls
				.map((call) => call.command)
				.filter((command) => command.type === 'dev_stop' || command.type === 'verify'),
		).toEqual([
			{ type: 'dev_stop', ref: 'store-front/main' },
			{ type: 'verify', ref: 'store-front/main' },
		]);
		await context.close();
	}, 20_000);

	it('Stop and verify where crew refuses the stop → no verify on top of running servers', async () => {
		server.crew.refuseCommand('dev_stop', 'Error: tmux is not answering');
		const { context, page } = await open('/setup/workstream/store-front/main');
		const card = page.locator('section.srv-card[data-mode="died"]');
		await card.getByRole('button', { name: 'Verify' }).click({ timeout: 5000 });
		await card.locator('.srv-confirm').getByRole('button', { name: 'Stop and verify' }).click();
		await waitUntil(() => commandsOf('dev_stop').length === 1);
		await card.locator('.result-line.bad').waitFor({ timeout: 5000 });
		await Bun.sleep(200);
		expect(commandsOf('verify')).toEqual([]);
		await context.close();
	}, 20_000);

	it('Verify on stopped servers asks nothing: only verify runs', async () => {
		server.crew.machines.local!.worktrees.find(
			(row) => row.ref === 'store-front/main',
		)!.devRunning = false;
		const { context, page } = await open('/setup/workstream/store-front/main');
		const card = page.locator('section.srv-card[data-mode="stopped"]');
		await card.getByRole('button', { name: 'Verify' }).click({ timeout: 5000 });
		await waitUntil(() => commandsOf('verify').length === 1);
		expect(await card.locator('.srv-confirm').count()).toBe(0);
		expect(commandsOf('dev_stop')).toEqual([]);
		expect(commandsOf('verify')).toEqual([{ type: 'verify', ref: 'store-front/main' }]);
		await context.close();
	}, 20_000);

	it('a failed install: its project listed with its install log open; Install again re-runs it once', async () => {
		const { context, page } = await open('/setup/workstream/store-front/wrk1');
		const card = page.locator('section.srv-card[data-mode="setup-failed"]');
		await card.locator('section.log-pane').waitFor({ timeout: 5000 });
		expect(
			await card.locator('.srv-line[data-project="store-api"]').getAttribute('data-state'),
		).toBe('failed');
		expect(commandsOf('setup_logs')).toContainEqual({
			type: 'setup_logs',
			ref: 'store-front/wrk1',
			project: 'store-api',
			lines: 200,
		});

		await card.getByRole('button', { name: 'Install again' }).click();
		await waitUntil(() => commandsOf('setup_rerun').length === 1);
		expect(commandsOf('setup_rerun')).toEqual([
			{ type: 'setup_rerun', ref: 'store-front/wrk1', projects: ['store-api', 'store-front'] },
		]);
		await context.close();
	}, 20_000);

	it("a failed verify, nothing running: the server's try is the log, read with its server", async () => {
		const wrk1 = server.crew.machines.local!.worktrees.find(
			(row) => row.ref === 'store-front/wrk1',
		)!;
		wrk1.issues = (wrk1.issues ?? []).filter((issue) => issue.stage === 'smoke');
		const { context, page } = await open('/setup/workstream/store-front/wrk1');
		const card = page.locator('section.srv-card[data-mode="verify-failed"]');
		const pane = card.locator('section.log-pane');
		await pane.getByText('web tried by the runner').waitFor({ timeout: 5000 });
		expect(commandsOf('setup_logs')).toContainEqual({
			type: 'setup_logs',
			ref: 'store-front/wrk1',
			project: 'store-front',
			server: 'web',
			lines: 200,
		});
		await context.close();
	}, 20_000);

	it('the old progress and logs links open the workstream page', async () => {
		for (const path of [
			'/setup/worktree/store-front/main/progress',
			'/setup/worktree/store-front/main/logs',
		]) {
			const { context, page } = await open(path);
			await page.locator('section.srv-card').waitFor({ timeout: 5000 });
			expect(await page.locator('.title-row h1').innerText()).toBe('main');
			expect(new URL(page.url()).pathname).toBe('/setup/workstream/store-front/main');
			await context.close();
		}
	}, 20_000);

	it('Esc goes up one breadcrumb: the workstream → the board, where its project is', async () => {
		const { context, page } = await open('/setup/worktree/store-front/main/rename');
		await page.locator('.crumbs .here', { hasText: 'Rename' }).waitFor({ timeout: 5000 });
		expect(await page.locator('.crumbs').innerText()).toMatch(
			/This Mac\s*›\s*store-front\s*›\s*main\s*›\s*Rename/,
		);

		await page.keyboard.press('Escape');
		await page.waitForURL('**/setup/workstream/store-front/main');
		await page.keyboard.press('Escape');
		await page.waitForURL((url) => url.pathname === '/setup');
		await context.close();
	}, 20_000);

	it("a project's old address shows the board, with the board's own address", async () => {
		for (const path of ['/setup/workspace/store-front', '/setup/workspace/admin/edit']) {
			const { context, page } = await open(path);
			await page.locator('tr[data-workstream="store-front/main"]').waitFor({ timeout: 5000 });
			expect(new URL(page.url()).pathname).toBe('/setup');
			await context.close();
		}
	}, 20_000);

	it('Set up never says workspace or worktree', async () => {
		for (const path of [
			'/setup',
			'/setup/repos',
			'/setup/workstreams/new',
			'/setup/workstream/store-front/main',
			'/setup/workstream/store-front/main/duplicate',
			'/setup/workstream/store-front/wrk1/rename',
			'/setup/repo/store-front',
			'/setup/repo/store-front/edit',
			'/setup/repos/new',
			'/setup/settings',
			'/setup/export',
		]) {
			const { context, page } = await open(path);
			await page.locator('section.page h1').first().waitFor({ timeout: 5000 });
			await Bun.sleep(400);
			const text = await page.locator('.setup').evaluate((root) => {
				const own = [...root.querySelectorAll('[aria-label], [placeholder], [title]')].map(
					(element) =>
						['aria-label', 'placeholder', 'title']
							.map((name) => element.getAttribute(name) ?? '')
							.join(' '),
				);

				return `${(root as HTMLElement).innerText} ${own.join(' ')}`;
			});

			expect({ path, words: text.match(/workspace|worktree/gi) ?? [] }).toEqual({
				path,
				words: [],
			});
			await context.close();
		}
	}, 60_000);

	it('a deep link survives a reload: the same page, on the same machine', async () => {
		const { context, page } = await open('/setup/repo/signals');
		await page.locator('h1', { hasText: 'signals' }).waitFor({ timeout: 5000 });
		await page.reload();
		await page.locator('h1', { hasText: 'signals' }).waitFor({ timeout: 5000 });
		expect(new URL(page.url()).pathname).toBe('/setup/repo/signals');
		await context.close();
	}, 20_000);
});

describe('Setup with Claude', () => {
	const REDIS = 'How should the worker reach Redis?';

	const openQuestion = (id: string): void => {
		server.store.dispatch({
			type: 'ask_opened',
			ask: {
				id,
				ref: 'setup',
				at: 1,
				kind: 'question',
				input: {},
				questions: [
					{
						question: REDIS,
						header: 'Environment',
						multiSelect: false,
						options: [
							{ label: 'I have Redis on :6379', description: 'Record REDIS_URL' },
							{ label: 'Skip the worker' },
						],
					},
				],
			},
		});
	};

	const answerOf = (askId: string) =>
		server.received.find(
			(entry) =>
				(entry.type === 'answer_question' || entry.type === 'decline_question') &&
				entry.askId === askId,
		);

	// Back to idle with nothing queued, for the next test.
	const settle = async (): Promise<void> => {
		for (let turn = 0; turn < 5 && server.store.state.sessions.setup?.status !== 'idle'; turn++) {
			server.store.dispatch({ type: 'turn_ended', ref: 'setup', costUsd: 0, text: '' });
		}

		await waitUntil(() => server.store.state.sessions.setup?.status === 'idle');
	};

	afterEach(settle);

	it('the stream as Chat draws it, a "✓ recorded" line under each crew command that recorded, its question docked above the composer', async () => {
		server.store.dispatch({
			type: 'tool',
			ref: 'setup',
			name: 'Bash',
			summary: 'run crew dev add signals --name=web --port=3000',
		});
		server.store.dispatch({
			type: 'tool_result',
			ref: 'setup',
			ok: true,
			summary: 'Added dev server',
		});
		server.store.dispatch({
			type: 'assistant_text',
			ref: 'setup',
			text: 'The worker needs **REDIS_URL**.',
		});
		openQuestion('setup-q1');
		const { context, page } = await open('/setup/chat');
		await page
			.locator('.rec-line', { hasText: '✓ recorded · Dev server: web :3000' })
			.waitFor({ timeout: 5000 });
		expect(await page.locator('.chat strong', { hasText: 'REDIS_URL' }).count()).toBe(1);
		// Docked at the card's foot, right above the composer; nothing to say aloud.
		const dock = page.locator('.ss-foot > section.sheet.question');
		await dock.waitFor({ timeout: 5000 });
		expect(
			await page
				.locator('.ss-foot > *')
				.evaluateAll((nodes) => nodes.map((node) => node.className)),
		).toEqual(['sheet question', 'reply']);
		expect(await dock.innerText()).not.toContain('Say');

		await dock.getByRole('button', { name: /Skip the worker/ }).click();
		await waitUntil(() => server.store.state.asks.every((ask) => ask.id !== 'setup-q1'));
		expect(answerOf('setup-q1')).toMatchObject({
			type: 'answer_question',
			answers: { [REDIS]: 'Skip the worker' },
		});
		await dock.waitFor({ state: 'detached', timeout: 5000 });

		// Your own words: "Something else…" opens the sheet's own field.
		openQuestion('setup-q2');
		await dock.getByRole('button', { name: 'Something else…' }).click();
		await dock.getByLabel('Your own answer').fill('use the one in docker compose');
		await dock.getByRole('button', { name: 'Answer', exact: true }).click();
		await waitUntil(() => server.store.state.asks.every((ask) => ask.id !== 'setup-q2'));
		expect(answerOf('setup-q2')).toMatchObject({
			answers: { [REDIS]: 'use the one in docker compose' },
		});
		await context.close();
	}, 20_000);

	it('on a phone: a long question and a permission with its reason open → inside the card, nothing scrolls sideways', async () => {
		const { context, page } = await open('/setup/chat', { width: 390, height: 844 });
		const isFootInside = () =>
			page.evaluate(() =>
				[...document.querySelectorAll('.ss-foot > *')].every(
					(node) => node.getBoundingClientRect().right <= window.innerWidth,
				),
			);

		const isInView = async (name: string) => {
			const box = await page.getByRole('button', { name, exact: true }).boundingBox();

			return box ? box.y + box.height <= 844 && box.x + box.width <= 390 : false;
		};

		try {
			openQuestion('setup-phone-q');
			const question = page.locator('.ss-foot > section.sheet.question');
			await question.waitFor({ timeout: 5000 });
			await question.getByRole('button', { name: 'Something else…' }).click();
			await question.getByLabel('Your own answer').waitFor({ timeout: 5000 });
			expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
			expect(await isFootInside()).toBe(true);
			expect(await isInView('Answer')).toBe(true);
			server.store.dispatch({ type: 'ask_closed', askId: 'setup-phone-q' });

			server.store.dispatch({
				type: 'ask_opened',
				ask: {
					id: 'setup-phone-p',
					ref: 'setup',
					at: 1,
					kind: 'permission',
					toolName: 'Bash',
					summary: 'run pnpm install',
					input: {
						command: `pnpm --filter @store/checkout-web install ${'--frozen-lockfile '.repeat(8)}`,
					},
					suggestions: [],
				},
			});
			const permission = page.locator('.ss-foot > section.sheet.permission');
			await permission.getByRole('button', { name: 'Deny and say why…' }).click();
			await permission.getByLabel('What should it do instead?').waitFor({ timeout: 5000 });
			expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
			expect(await isFootInside()).toBe(true);
			expect(await isInView('Deny and send')).toBe(true);
			server.store.dispatch({ type: 'ask_closed', askId: 'setup-phone-p' });
		} finally {
			await context.close();
		}
	}, 20_000);

	it('✕ declines the question', async () => {
		openQuestion('setup-q3');
		const { context, page } = await open('/setup/chat');
		await page.getByRole('button', { name: 'Decline the question' }).click();
		await waitUntil(() => server.store.state.asks.every((ask) => ask.id !== 'setup-q3'));
		expect(answerOf('setup-q3')).toMatchObject({ type: 'decline_question' });
		await page.locator('.ss-foot .sheet').waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	}, 20_000);

	it('busy: the reply arriving with its caret, your words queued below it, sent when the turn ends', async () => {
		server.store.dispatch({ type: 'send', ref: 'setup', text: 'check this machine' });
		server.store.dispatch({ type: 'text_delta', ref: 'setup', text: 'Reading the compose file' });
		const { context, page } = await open('/setup/chat');
		await page
			.locator('.chat .line.text', { hasText: 'Reading the compose file' })
			.locator('.caret')
			.waitFor({ timeout: 5000 });

		await page.getByLabel('Reply to setup').fill('then add signals');
		await page.getByRole('button', { name: 'Queue', exact: true }).click();
		const queued = page.locator('.ss-foot .queue .qitem', { hasText: 'then add signals' });
		await queued.waitFor({ timeout: 5000 });
		expect(await queued.locator('.qtag').textContent()).toBe('queued 1');
		expect(server.store.state.sessions.setup?.queue.map((item) => item.text)).toEqual([
			'then add signals',
		]);

		server.store.dispatch({ type: 'turn_ended', ref: 'setup', costUsd: 0, text: '' });
		await queued.waitFor({ state: 'detached', timeout: 5000 });
		await page
			.locator('.chat .line.user', { hasText: 'then add signals' })
			.waitFor({ timeout: 5000 });
		await context.close();
	}, 20_000);

	it('"Fix with Claude" while setup is idle → the chat, the prompt in its composer and focused, once', async () => {
		await waitUntil(() => server.store.state.sessions.setup?.status === 'idle');
		const { context, page } = await open('/setup');
		await page
			.locator('.problem', { hasText: 'store-front/wrk1' })
			.getByRole('button', { name: 'Fix with Claude' })
			.click();
		await page.waitForURL('**/setup/chat');
		const composer = page.getByLabel('Reply to setup');
		expect(await composer.inputValue()).toContain('store-front/wrk1');
		expect(await composer.evaluate((node) => node === document.activeElement)).toBe(true);

		// Handed over once: away and back, the composer is empty.
		await page.goBack();
		await page.waitForURL(/\/setup$/);
		await page.locator('.claude-card').getByRole('button', { name: 'Open' }).click();
		await page.waitForURL('**/setup/chat');
		expect(await page.getByLabel('Reply to setup').inputValue()).toBe('');
		await context.close();
	}, 20_000);

	it('a file picked with the paperclip goes with the next reply; Send with no words sends it', async () => {
		await waitUntil(() => server.store.state.sessions.setup?.status === 'idle');
		const { context, page } = await open('/setup/chat');
		const chooser = page.waitForEvent('filechooser');

		await page.getByRole('button', { name: 'Attach files' }).click();
		await (await chooser).setFiles({
			name: 'compose.yml',
			mimeType: 'text/yaml',
			buffer: Buffer.from('services: {}'),
		});
		await page.locator('.ss-foot .att-chip', { hasText: 'compose.yml' }).waitFor({ timeout: 5000 });
		await page.getByRole('button', { name: 'Send', exact: true }).click();
		await page
			.locator('.chat .line.user', { hasText: '(attached)' })
			.locator('.att-chip', { hasText: 'compose.yml' })
			.waitFor({ timeout: 5000 });
		expect(server.store.state.attachments.setup).toBeUndefined();
		await context.close();
	}, 20_000);

	it('"/" in the chat → the setup session\'s commands; /reload-skills picked runs on it', async () => {
		await waitUntil(() => server.store.state.sessions.setup?.status === 'idle');
		server.store.dispatch({
			type: 'commands_listed',
			ref: 'setup',
			commands: [{ name: 'crew', description: 'Drive crew', argumentHint: '' }],
		});
		const { context, page } = await open('/setup/chat');
		const field = page.getByLabel('Reply to setup');

		await field.fill('/');
		const menu = page.getByRole('listbox', { name: 'Commands' });
		await menu.waitFor({ timeout: 5000 });
		expect(await menu.getByRole('option').first().textContent()).toContain('/crew');

		await field.fill('/reload-s');
		await field.press('Enter');
		await waitUntil(() =>
			server.received.some((entry) => entry.type === 'reload_session' && entry.ref === 'setup'),
		);
		expect(await field.inputValue()).toBe('');

		await field.fill('/model sonnet');
		await field.press('Enter');
		await waitUntil(() =>
			server.received.some(
				(entry) => entry.type === 'set_model' && entry.ref === 'setup' && entry.model === 'sonnet',
			),
		);
		await context.close();
	}, 20_000);

	it("a crew command Claude runs on a worktree → that worktree's servers beside the chat; × closes it", async () => {
		await waitUntil(() => server.store.state.sessions.setup?.status === 'idle');
		server.store.dispatch({
			type: 'tool',
			ref: 'setup',
			name: 'Bash',
			summary: 'run crew dev check store-front/main',
		});
		const { context, page } = await open('/setup/chat');
		const panel = page.getByRole('complementary', { name: 'store-front/main beside the chat' });
		await panel.locator('section.srv-card').waitFor({ timeout: 5000 });
		expect(await panel.locator('.srv-line[data-server="web"]').count()).toBe(1);

		await panel.getByRole('button', { name: 'Close the panel' }).click();
		await panel.waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	}, 20_000);

	it('"@" in the chat → this machine\'s worktrees and projects; Enter puts in the name', async () => {
		await waitUntil(() => server.store.state.sessions.setup?.status === 'idle');
		const { context, page } = await open('/setup/chat');
		const field = page.getByLabel('Reply to setup');
		const menu = page.getByRole('listbox', { name: 'Workstreams and repos' });

		await field.pressSequentially('restart @store');
		await menu.getByRole('option').first().waitFor({ timeout: 5000 });
		const entries = await menu.locator('.slash-name').allInnerTexts();
		expect(entries).toContain('store-front/main');
		expect(entries).toContain('store-api');
		expect(entries[0]).toBe('store-front/main');

		await field.press('Enter');
		expect(await field.inputValue()).toBe('restart store-front/main ');
		await menu.waitFor({ state: 'detached', timeout: 5000 });
		expect(
			server.received.some(
				(entry) => entry.type === 'send' && entry.text.includes('restart store-front'),
			),
		).toBe(false);
		await context.close();
	}, 20_000);

	it('"@" in the board\'s Setup with Claude box too; Enter sends it at once and opens the chat with the worktree beside', async () => {
		await waitUntil(() => server.store.state.sessions.setup?.status === 'idle');
		const { context, page } = await open('/setup');
		const field = page.getByLabel('Ask setup');
		const menu = page.getByRole('listbox', { name: 'Workstreams and repos' });

		await field.pressSequentially('verify @store-front/m');
		await menu.getByRole('option').first().waitFor({ timeout: 5000 });
		expect(await menu.locator('.slash-name').allInnerTexts()).toEqual(['store-front/main']);

		await field.press('Enter');
		expect(await field.inputValue()).toBe('verify store-front/main ');
		await menu.waitFor({ state: 'detached', timeout: 5000 });

		await field.press('Enter');
		await page.waitForURL('**/setup/chat');
		// Sent with the one Enter: nothing left to send again in the chat.
		await waitUntil(() =>
			server.received.some(
				(entry) =>
					entry.type === 'send' &&
					entry.ref === 'setup' &&
					entry.text === 'verify store-front/main',
			),
		);
		expect(await page.getByLabel('Reply to setup').inputValue()).toBe('');
		await page
			.getByRole('complementary', { name: 'store-front/main beside the chat' })
			.waitFor({ timeout: 5000 });
		await context.close();
	}, 20_000);

	describe("a remote machine's chat", () => {
		const VM1 = { id: 'vm1', host: 'dev@vm1', name: 'Build box' };
		const LOCAL_WORKTREES = [createWorktree('setup', true), createWorktree('store-front/main')];

		beforeEach(() => {
			server.store.dispatch({ type: 'machines', machines: [VM1] });
			server.store.dispatch({
				type: 'worktrees',
				worktrees: [...LOCAL_WORKTREES, { ...createWorktree('vm1:setup', true), label: 'setup' }],
			});
			server.store.dispatch({
				type: 'machine_resynced',
				id: 'vm1',
				inputs: [{ type: 'session_started', ref: 'vm1:setup' }],
			});
		});

		afterEach(() => {
			for (const ask of server.store.state.asks) {
				server.store.dispatch({ type: 'decline_question', askId: ask.id });
			}

			server.store.dispatch({ type: 'machines', machines: [] });
			server.store.dispatch({ type: 'worktrees', worktrees: LOCAL_WORKTREES });
		});

		it("Send from the idle composer goes to that machine's setup session", async () => {
			await waitUntil(() => server.store.state.sessions['vm1:setup']?.status === 'idle');
			const { context, page } = await open('/setup/chat?on=vm1');
			await page.getByLabel('Reply to setup').fill('check this machine');
			await page.getByRole('button', { name: 'Send', exact: true }).click();
			const findSent = () =>
				server.received.find(
					(entry) => entry.type === 'send' && entry.text === 'check this machine',
				);
			await waitUntil(() => findSent() !== undefined);
			expect(findSent()).toMatchObject({ type: 'send', ref: 'vm1:setup' });
			await context.close();
		}, 20_000);

		it("its own question docked, never this Mac's; answering it leaves this Mac's open", async () => {
			openQuestion('setup-local');
			server.store.dispatch({
				type: 'ask_opened',
				ask: {
					id: 'setup-vm1',
					ref: 'vm1:setup',
					at: 2,
					kind: 'question',
					input: {},
					questions: [
						{
							question: 'Which Postgres on the build box?',
							header: 'Database',
							multiSelect: false,
							options: [{ label: 'The local one' }, { label: 'Skip it' }],
						},
					],
				},
			});
			const { context, page } = await open('/setup/chat?on=vm1');
			const dock = page.locator('.ss-foot > section.sheet.question');
			await dock.waitFor({ timeout: 5000 });
			expect(await page.locator('.ss-foot section.sheet').count()).toBe(1);
			expect(await dock.innerText()).toContain('Which Postgres on the build box?');
			expect(await dock.innerText()).not.toContain(REDIS);

			await dock.getByRole('button', { name: /The local one/ }).click();
			await waitUntil(() => server.store.state.asks.every((ask) => ask.id !== 'setup-vm1'));
			expect(answerOf('setup-vm1')).toMatchObject({
				type: 'answer_question',
				answers: { 'Which Postgres on the build box?': 'The local one' },
			});
			expect(server.store.state.asks.map((ask) => ask.id)).toEqual(['setup-local']);
			await context.close();
		}, 20_000);
	});
});

describe('moving to another machine', () => {
	const writeBundle = (bundle: unknown): string => {
		const file = join(mkdtempSync(join(tmpdir(), 'crew-import-')), 'crew-export.json');
		writeFileSync(file, JSON.stringify(bundle));

		return file;
	};

	// This machine's export, kept past its browser context (a download goes with the context).
	const exportEverything = async (): Promise<string> => {
		const { context, page } = await open('/setup/export');
		await page.locator('[data-row="admin"]').waitFor({ timeout: 5000 });
		const [download] = await Promise.all([
			page.waitForEvent('download'),
			page.getByRole('button', { name: 'Save crew-export.json' }).click(),
		]);
		const text = await Bun.file(await download.path()).text();
		await context.close();

		return writeBundle(JSON.parse(text));
	};

	it('Export: workspaces bring their projects; the picks decide the export; the file is saved', async () => {
		const { context, page } = await open('/setup/settings');
		await page.getByRole('button', { name: 'Export…' }).click();
		await page.waitForURL('**/setup/export');
		const exportPage = page.locator('section[aria-label="Export"]');
		await exportPage.locator('[data-row="admin"]').waitFor({ timeout: 5000 });
		expect(await exportPage.locator('[data-member="signals"]').innerText()).toContain('setup only');

		await exportPage.locator('[data-row="admin"]').click();
		await exportPage.locator('[data-row="store-front"]').click();
		expect(
			await exportPage.getByRole('button', { name: 'Save crew-export.json' }).isDisabled(),
		).toBe(true);
		await exportPage.locator('[data-row="store-front"]').click();
		await exportPage.locator('[data-row="admin"]').click();

		const [download] = await Promise.all([
			page.waitForEvent('download'),
			exportPage.getByRole('button', { name: 'Save crew-export.json' }).click(),
		]);
		expect(download.suggestedFilename()).toBe('crew-export.json');
		expect(commandsOf('export')).toEqual([{ type: 'export', all: true }]);
		const bundle = JSON.parse(await Bun.file(await download.path()).text()) as {
			version: number;
			projects: { name: string; path?: string }[];
		};
		expect(bundle.version).toBe(2);
		expect(bundle.projects.every((project) => project.path === undefined)).toBe(true);
		await exportPage.getByText(/Saved crew-export.json/).waitFor({ timeout: 5000 });
		await context.close();
	}, 20_000);

	it('Import: every choice first, one Import, progress, then Chat on the new session', async () => {
		const file = await exportEverything();

		// The other machine: nothing recorded, but store-front is already checked out there.
		server.crew.reset('empty');
		const { context, page } = await open('/setup/import');
		const importPage = page.locator('section[aria-label="Import"]');
		await importPage.getByLabel('Export file').setInputFiles(file);
		const storeFront = importPage.locator('[data-project="store-front"]');
		// Found checked out here: cloned all the same, the developer's checkout left as it is.
		await storeFront
			.getByText('clone from its remote (yours at /Users/dev/code/store-front stays as it is)')
			.waitFor({ timeout: 5000 });
		expect(await storeFront.getByRole('button', { name: 'Use mine' }).count()).toBe(0);
		expect(await importPage.locator('[aria-current="step"]').innerText()).toBe('Choose');
		const go = importPage.getByRole('button', { name: /choice left|Import \d/ });
		expect(await go.innerText()).toBe('1 choice left');
		expect(await go.isDisabled()).toBe(true);
		expect(await importPage.locator('[data-row="store-front"]').innerText()).toContain(
			'waits on signals',
		);

		const signals = importPage.locator('[data-project="signals"]');
		await signals.getByRole('button', { name: 'Skip' }).click();
		expect(await importPage.locator('[data-row="store-front"]').isDisabled()).toBe(true);
		expect(await importPage.locator('[data-row="store-front"]').innerText()).toContain(
			'needs signals',
		);

		await signals.getByRole('button', { name: 'Point at a folder' }).click();
		await signals.getByLabel('Folder for signals').fill('/Users/dev/code/signals');
		await importPage.getByRole('button', { name: 'Import 5 items' }).click();

		await importPage.getByRole('heading', { name: 'Imported' }).waitFor({ timeout: 15_000 });
		expect(await importPage.getByText('3 repos and 2 projects came in.').count()).toBe(1);
		expect(
			commandsOf('import_project').map((command) => ('path' in command ? command.path : 'clone')),
		).toEqual(['clone', 'clone', '/Users/dev/code/signals']);
		expect(
			commandsOf('import_workspace').map((command) => 'name' in command && command.name),
		).toEqual(['store-front', 'admin']);

		await importPage.getByRole('button', { name: /Open Chat/ }).click();
		await page.waitForURL('**/chat/session/store-front/main');
		await waitUntil(() => server.store.state.active.includes('store-front/main'));
		server.store.dispatch({ type: 'deactivate', ref: 'store-front/main' });
		await context.close();
	}, 40_000);

	it('a different repo here under that name: Replace mine is refused while a workspace uses it; Import as -2 works', async () => {
		const file = writeBundle({
			version: 2,
			projects: [{ name: 'store-api', remote: 'git@github.com:other/store-api.git' }],
			workspaces: [],
		});
		const { context, page } = await open('/setup/import');
		const importPage = page.locator('section[aria-label="Import"]');
		await importPage.getByLabel('Export file').setInputFiles(file);
		const row = importPage.locator('[data-project="store-api"]');
		await row.getByText(/a different repo here has that name/).waitFor({ timeout: 5000 });
		await row.locator('button[disabled]', { hasText: 'Replace mine' }).waitFor({ timeout: 5000 });
		expect(await row.getByRole('button', { name: 'Replace mine' }).getAttribute('title')).toContain(
			'store-api is in store-front here',
		);

		await row.getByRole('button', { name: 'Import as store-api-2' }).click();
		await importPage.getByRole('button', { name: 'Import 1 item' }).click();
		await importPage.getByRole('heading', { name: 'Imported' }).waitFor({ timeout: 10_000 });
		expect(commandsOf('import_project')).toEqual([
			{
				type: 'import_project',
				bundle: expect.any(String),
				name: 'store-api',
				rename: 'store-api-2',
			},
		]);
		await importPage.getByRole('button', { name: /Go to the board/ }).waitFor();
		expect(await importPage.getByRole('button', { name: /Open Chat/ }).isDisabled()).toBe(true);
		await importPage.getByRole('button', { name: /Go to the board/ }).click();
		await page.waitForURL((url) => url.pathname === '/setup');
		await page.locator('tbody[data-project="store-front"]').waitFor({ timeout: 5000 });
		await context.close();
	}, 30_000);

	it("a file that isn't an export → crew's refusal, still on the file step", async () => {
		const file = writeBundle({ hello: 'world' });
		const { context, page } = await open('/setup/import');
		const importPage = page.locator('section[aria-label="Import"]');
		await importPage.getByLabel('Export file').setInputFiles(file);
		await importPage.locator('.result-line.bad').waitFor({ timeout: 5000 });
		expect(await importPage.locator('.result-line.bad').innerText()).toContain('not a crew export');
		expect(await importPage.locator('[aria-current="step"]').innerText()).toBe('File');
		await context.close();
	}, 20_000);

	it('at phone width the choices fit: nothing scrolls sideways', async () => {
		const file = await exportEverything();
		server.crew.reset('empty');

		const { context, page } = await open('/setup/import', { width: 390, height: 844 });
		await page.getByLabel('Export file').setInputFiles(file);
		await page.locator('[data-project="signals"]').waitFor({ timeout: 5000 });
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
		await context.close();
	}, 20_000);
});

describe('first run', () => {
	// Never finished or skipped on this Mac: the first run is for these.
	beforeEach(() => {
		server.store.dispatch({ type: 'set_onboarded', onboarded: false });
	});

	const onboardedSent = () => server.received.filter((entry) => entry.type === 'set_onboarded');

	// The first run is Home on a Mac with no worktree yet: the opening and its three ways in, then
	// its steps under the wordmark.
	const startFirstRun = async (path = '/', viewport?: { width: number; height: number }) => {
		const opened = await open(path, viewport);
		const flow = opened.page.locator('main[aria-label="First run"]');
		await flow.getByRole('button', { name: /Set it up step by step/ }).click({ timeout: 5000 });

		return { ...opened, flow };
	};

	const currentStep = (flow: Locator) => flow.locator('.fr-progress [aria-current="step"]');

	// Past the repos step with every found checkout added, the workstream's project named.
	const makeWorkstream = async (flow: Locator, name?: string) => {
		await flow.locator('[data-row="checkout-api"]').waitFor({ timeout: 5000 });
		await flow.getByRole('button', { name: 'Add 3 repos' }).click();
		await flow.getByRole('heading', { name: 'Make a workstream' }).waitFor({ timeout: 5000 });

		if (name) {
			await flow.getByRole('textbox', { name: 'Project', exact: true }).fill(name);
		}
	};

	const leaveSession = (ref: string) => {
		server.latency.worktreesMs = 0;
		server.store.dispatch({ type: 'deactivate', ref });
		server.store.dispatch({
			type: 'worktrees',
			worktrees: [createWorktree('setup', true), createWorktree('store-front/main')],
		});
	};

	it('opening → pick checkouts → a workstream → an install fails → Retry → ready → Open Chat on its session', async () => {
		server.crew.reset('empty');
		server.crew.failInstall('infra-ops');
		const { context, page, flow } = await startFirstRun();
		expect(await currentStep(flow).innerText()).toBe('Repos');
		expect(await flow.getByText('Import from another machine').count()).toBe(0);

		await makeWorkstream(flow);
		// Found checkouts come in by their remote (crew clones its own); one with none, by its folder.
		expect(commandsOf('add_project')).toEqual([
			{ type: 'add_project', name: 'store-front', url: 'git@github.com:example/store-front.git' },
			{
				type: 'add_project',
				name: 'checkout-api',
				url: 'https://github.com/example/checkout-api.git',
			},
			{ type: 'add_project', name: 'infra-ops', path: '/Users/dev/repos/infra-ops' },
		]);
		expect(await currentStep(flow).innerText()).toBe('Workstream');
		await flow.getByText('your session: store-front/main').waitFor({ timeout: 5000 });

		await flow.getByRole('button', { name: 'Create store-front/main' }).click();
		await flow
			.getByRole('heading', { name: 'Getting store-front/main ready' })
			.waitFor({ timeout: 5000 });
		expect(commandsOf('add_workstream')).toEqual([
			{
				type: 'add_workstream',
				ref: 'store-front/main',
				repos: ['store-front', 'checkout-api', 'infra-ops'],
			},
		]);
		expect(await currentStep(flow).innerText()).toBe('Getting it ready');
		const fail = flow.locator('.fail');
		await fail.getByText(/infra-ops: install failed/).waitFor({ timeout: 10_000 });
		await fail.getByRole('button', { name: 'Retry' }).click();
		await fail.waitFor({ state: 'detached', timeout: 10_000 });

		await flow
			.getByRole('heading', { name: 'store-front/main is ready' })
			.waitFor({ timeout: 10_000 });
		expect(await flow.getByText('3 repos checked out and installed.').count()).toBe(1);
		// Reaching the last step is the first run done: it never opens again.
		await waitUntil(() => server.store.state.onboarded);
		expect(commandsOf('setup_rerun')).toEqual([
			{ type: 'setup_rerun', ref: 'store-front/main', projects: ['infra-ops'] },
		]);
		const voice = flow.getByRole('button', { name: /Open Chat/ });
		expect(await voice.evaluate((node) => node === document.activeElement)).toBe(true);

		await page.keyboard.press('Enter');
		await page.waitForURL('**/chat/session/store-front/main');
		await waitUntil(() => server.store.state.active.includes('store-front/main'));
		server.store.dispatch({ type: 'deactivate', ref: 'store-front/main' });
		await context.close();
	}, 40_000);

	it('Open Chat on a worktree the server has not listed yet → it is read at once, activated and shown', async () => {
		server.crew.reset('empty');
		const { context, page, flow } = await startFirstRun();
		await makeWorkstream(flow, 'checkout-api');
		await flow.getByRole('button', { name: 'Create checkout-api/main' }).click();
		await flow
			.getByRole('heading', { name: 'checkout-api/main is ready' })
			.waitFor({ timeout: 10_000 });
		expect(server.store.state.sessions['checkout-api/main']).toBeUndefined();
		// As live: crew's list has it only after the click, and the page waits for that.
		server.latency.worktreesMs = 400;

		await flow.getByRole('button', { name: /Open Chat/ }).click();
		await page.waitForURL('**/chat/session/checkout-api/main');
		expect(server.store.state.active).toContain('checkout-api/main');
		await page.getByRole('heading', { name: 'checkout-api/main' }).waitFor({ timeout: 5000 });

		leaveSession('checkout-api/main');
		await context.close();
	}, 40_000);

	it('a failure carried on → the last step says what failed; Fix with Claude → the chat with the prompt', async () => {
		server.crew.reset('empty');
		server.crew.failInstall('infra-ops');
		await waitUntil(() => server.store.state.sessions.setup?.status === 'idle');
		const { context, page, flow } = await startFirstRun();
		await makeWorkstream(flow);
		await flow.getByRole('button', { name: 'Create store-front/main' }).click();
		await flow
			.locator('.fail')
			.getByText(/infra-ops: install failed/)
			.waitFor({ timeout: 10_000 });

		await flow.getByRole('button', { name: 'Continue' }).click();
		await flow
			.getByText('2 of 3 repos installed; infra-ops failed: Set up shows it.')
			.waitFor({ timeout: 5000 });
		await flow.getByRole('button', { name: /Go to Set up/ }).click();
		await page.waitForURL((url) => url.pathname === '/setup');
		// The worktree exists now: the board stays, it never sends the developer back.
		await page.locator('.matrix').waitFor({ timeout: 5000 });
		await Bun.sleep(300);
		expect(new URL(page.url()).pathname).toBe('/setup');
		await context.close();

		// Reopened while it is still failed: the launcher, no first run.
		const again = await open('/');
		await again.page.locator('main[aria-label="Home"] .launch-choices').waitFor({ timeout: 5000 });
		expect(await again.page.locator('main[aria-label="First run"]').count()).toBe(0);
		await again.context.close();
	}, 40_000);

	it('Fix with Claude from the first run → Set up with Claude, the prompt in its composer', async () => {
		server.crew.reset('empty');
		server.crew.failInstall('infra-ops');
		await waitUntil(() => server.store.state.sessions.setup?.status === 'idle');
		const { context, page, flow } = await startFirstRun();
		await makeWorkstream(flow);
		await flow.getByRole('button', { name: 'Create store-front/main' }).click();
		const fail = flow.locator('.fail');
		await fail.getByText(/infra-ops: install failed/).waitFor({ timeout: 10_000 });

		await fail.getByRole('button', { name: 'Fix with Claude' }).click();
		await page.waitForURL('**/setup/chat');
		// Set up asks it once it is up, through its own busy check: the composer fills a beat later.
		await page.waitForFunction(
			() =>
				(
					document.querySelector('[aria-label="Reply to setup"]') as HTMLInputElement | null
				)?.value.startsWith('Fix infra-ops in store-front/main: '),
			undefined,
			{ timeout: 5000 },
		);
		await context.close();
	}, 40_000);

	it('Add by URL → crew add project with the URL, the project added in place', async () => {
		server.crew.reset('empty');
		const { context, flow } = await startFirstRun();
		await flow.getByRole('button', { name: 'Add by URL' }).click();
		await flow
			.getByRole('textbox', { name: 'Git URL' })
			.fill('https://github.com/acme/payments.git');
		await flow.getByRole('button', { name: 'Add payments' }).click();
		await flow.locator('[data-row="payments"]').waitFor({ timeout: 5000 });

		expect(commandsOf('add_project')).toEqual([
			{ type: 'add_project', name: 'payments', url: 'https://github.com/acme/payments.git' },
		]);
		expect(await flow.locator('[data-row="payments"]').innerText()).toContain('added');
		await context.close();
	}, 20_000);

	it('repos already added → the opening goes to the workstream; Back, nothing new ticked → Continue', async () => {
		server.crew.reset('empty');
		const first = await startFirstRun();
		await makeWorkstream(first.flow);
		await first.context.close();

		const { context, flow } = await startFirstRun();
		await flow.getByRole('heading', { name: 'Make a workstream' }).waitFor({ timeout: 5000 });
		await flow.getByRole('button', { name: 'Back' }).click();
		await flow.locator('[data-row="infra-ops"]').waitFor({ timeout: 5000 });
		await flow.getByRole('button', { name: 'Continue' }).click();
		await flow.getByRole('heading', { name: 'Make a workstream' }).waitFor({ timeout: 5000 });
		expect(commandsOf('add_project')).toHaveLength(3);
		await context.close();
	}, 30_000);

	it('reopened while its worktree installs → straight back to its progress, then ready', async () => {
		server.crew.reset('empty');
		const first = await startFirstRun();
		await makeWorkstream(first.flow);
		await first.flow.getByRole('button', { name: 'Create store-front/main' }).click();
		await first.flow
			.getByRole('heading', { name: 'Getting store-front/main ready' })
			.waitFor({ timeout: 5000 });
		await first.context.close();
		// Held mid-install: its runners started in the future never finish until let go.
		const run = server.crew.machines.local?.worktrees.find(
			(worktree) => worktree.ref === 'store-front/main',
		)?.run;
		expect(run).toBeTruthy();

		if (run) {
			run.startedAt = Date.now() + 60_000;
		}

		const { context, page } = await open('/');
		const flow = page.locator('main[aria-label="First run"]');
		await flow
			.getByRole('heading', { name: 'Getting store-front/main ready' })
			.waitFor({ timeout: 5000 });
		expect(await flow.locator('.fr-ways').count()).toBe(0);

		if (run) {
			run.startedAt = 0;
		}

		await flow
			.getByRole('heading', { name: 'store-front/main is ready' })
			.waitFor({ timeout: 10_000 });
		await context.close();
	}, 40_000);

	it("Set up's board on a first run → the first run, at /", async () => {
		server.crew.reset('empty');
		const { context, page } = await open('/setup');
		await page.waitForURL((url) => url.pathname === '/', { timeout: 5000 });
		await page.getByRole('button', { name: /Set it up step by step/ }).waitFor({ timeout: 5000 });
		await context.close();
	}, 20_000);

	it('the opening: three ways in; Skip → the empty board; a reload of / → Home, never the first run again', async () => {
		server.crew.reset('empty');
		const { context, page } = await open('/');
		const flow = page.locator('main[aria-label="First run"]');
		const ways = flow.locator('.launch-choice');
		await flow.getByRole('button', { name: /Set it up step by step/ }).waitFor({ timeout: 5000 });

		expect(await ways.locator('b').allInnerTexts()).toEqual([
			'Import',
			'Set it up step by step',
			'Skip',
		]);
		await flow.getByRole('button', { name: /Skip/ }).click();
		await page.waitForURL((url) => url.pathname === '/setup');
		const empty = page.locator('section.empty-board');
		await empty.waitFor({ timeout: 5000 });
		expect(await empty.locator('.empty-way b').allInnerTexts()).toEqual([
			'New workstream',
			'Import',
			'Ask Claude',
		]);
		expect(server.store.state.onboarded).toBe(true);

		// Onboarded with nothing set up: the board stays empty, it never sends back to the first run.
		await page.reload();
		await empty.waitFor({ timeout: 5000 });
		await Bun.sleep(300);
		expect(new URL(page.url()).pathname).toBe('/setup');

		await page.goto(server.url('/'));
		await page.locator('main[aria-label="Home"] .launch-choices').waitFor({ timeout: 5000 });
		expect(await page.locator('main[aria-label="First run"]').count()).toBe(0);
		await context.close();
	}, 20_000);

	it("Import from the opening → Set up's import, the first run done", async () => {
		server.crew.reset('empty');
		const { context, page } = await open('/');
		await page
			.locator('main[aria-label="First run"]')
			.getByRole('button', { name: /^Import/ })
			.click({ timeout: 5000 });
		await page.waitForURL('**/setup/import');
		await page.locator('section[aria-label="Import"]').waitFor({ timeout: 5000 });
		await waitUntil(() => server.store.state.onboarded);
		await context.close();
	}, 20_000);

	it('a Mac crew already set up, never marked → Home, marked onboarded exactly once', async () => {
		const before = onboardedSent().length;
		const { context, page } = await open('/');
		await page.locator('main[aria-label="Home"] .launch-choices').waitFor({ timeout: 5000 });
		await waitUntil(() => server.store.state.onboarded);
		await Bun.sleep(300);

		expect(onboardedSent().slice(before)).toEqual([{ type: 'set_onboarded', onboarded: true }]);
		expect(await page.locator('main[aria-label="First run"]').count()).toBe(0);
		await context.close();
	}, 20_000);

	it('a reload of / → the title from the first frame, never a "Connecting…" card before it', async () => {
		const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
		// Watches every frame of the page for the card, from before the app's first render.
		await context.addInitScript(() => {
			const seen = { connecting: false };
			Object.assign(window, { seen });
			new MutationObserver(() => {
				if (document.body?.innerText.includes('Connecting')) {
					seen.connecting = true;
				}
			}).observe(document, { childList: true, subtree: true, characterData: true });
		});
		const page = await context.newPage();
		page.on('pageerror', (error) => pageErrors.push(error.message));
		await page.goto(server.loginUrl());
		await page.goto(server.url('/'));
		await page.locator('.intro').waitFor({ timeout: 5000 });
		await page.locator('.intro').waitFor({ state: 'detached', timeout: 8000 });
		await page.locator('main[aria-label="Home"]').waitFor({ timeout: 5000 });

		expect(
			await page.evaluate(
				() => (window as unknown as { seen: { connecting: boolean } }).seen.connecting,
			),
		).toBe(false);
		await context.close();
	}, 20_000);

	it('with motion: the title plays once per load, never again on the way back from Chat', async () => {
		const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
		const page = await context.newPage();
		page.on('pageerror', (error) => pageErrors.push(error.message));
		await page.goto(server.loginUrl());
		await page.goto(server.url('/'));
		await page.locator('.intro').first().waitFor({ timeout: 5000 });
		await page.locator('.intro').waitFor({ state: 'detached', timeout: 8000 });

		await page.locator('.launch-choice', { hasText: 'Chat' }).click();
		await page.waitForURL((url) => url.pathname.startsWith('/chat'));

		await page.getByRole('button', { name: 'crew Chat' }).click();
		await page.locator('main[aria-label="Home"] .launch-choices').waitFor({ timeout: 5000 });
		await Bun.sleep(400);
		expect(await page.locator('.intro').count()).toBe(0);
		await context.close();
	}, 30_000);

	it('with motion: the opening dissolves onto the first run, step by step takes it on', async () => {
		server.crew.reset('empty');
		const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
		const page = await context.newPage();
		page.on('pageerror', (error) => pageErrors.push(error.message));
		await page.goto(server.loginUrl());
		await page.goto(server.url('/'));
		await page.locator('.intro').waitFor({ state: 'detached', timeout: 6000 });
		await page.getByRole('button', { name: /Set it up step by step/ }).click();
		await page.getByRole('heading', { name: 'Pick your repos' }).waitFor({ timeout: 5000 });
		await context.close();
	}, 20_000);

	it('at phone width every step fits: nothing scrolls sideways', async () => {
		server.crew.reset('empty');
		const { context, page, flow } = await startFirstRun('/', { width: 390, height: 844 });
		const width = () => page.evaluate(() => document.querySelector('.first-run')?.scrollWidth ?? 0);
		await flow.locator('[data-row="checkout-api"]').waitFor({ timeout: 5000 });
		expect(await width()).toBe(390);

		await makeWorkstream(flow);
		expect(await width()).toBe(390);
		await flow.getByRole('button', { name: 'Create store-front/main' }).click();
		await flow
			.getByRole('heading', { name: 'store-front/main is ready' })
			.waitFor({ timeout: 10_000 });
		expect(await width()).toBe(390);
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
		await context.close();
	}, 40_000);
});

interface RemovalCase {
	name: string;
	path: string;
	// Puts the fake crew where the removal is allowed.
	arrange?: () => void;
	// The button (or its label) that opens the confirm.
	open: (page: Page) => Promise<void>;
	dialog: string;
	// What it costs, said before anything runs.
	cost: string;
	type: SetupCommand['type'];
	command: SetupCommand;
	action: string;
	typed?: string;
	after: (page: Page) => Promise<void>;
}

const writeBundle = (): string => {
	const file = join(mkdtempSync(join(tmpdir(), 'voiceos-bundle-')), 'crew-export.json');

	writeFileSync(
		file,
		JSON.stringify({
			version: 2,
			projects: [{ name: 'store-front', remote: 'git@github.com:example/store-front.git' }],
			workspaces: [],
		}),
	);

	return file;
};

const REMOVALS: RemovalCase[] = [
	{
		name: 'rm project',
		path: '/setup/repo/signals',
		arrange: () => {
			for (const worktree of server.crew.machines.local?.worktrees ?? []) {
				worktree.repos = worktree.repos.filter((member) => member.name !== 'signals');
			}
		},
		open: (page) => page.getByRole('button', { name: 'Remove repo' }).click(),
		dialog: 'Remove signals from This Mac?',
		cost: 'A checkout crew cloned goes to the trash',
		type: 'rm_project',
		command: { type: 'rm_project', name: 'signals', confirm: true },
		action: 'Remove repo',
		after: (page) => page.waitForURL('**/setup/repos'),
	},
	{
		name: 'rm repo',
		path: '/setup/workstream/store-front/main',
		open: (page) =>
			page.getByRole('button', { name: 'Remove store-api from store-front/main' }).click(),
		dialog: 'Take store-api out of store-front/main?',
		cost: '1 uncommitted file',
		type: 'rm_repo',
		command: { type: 'rm_repo', ref: 'store-front/main', repo: 'store-api', confirm: true },
		action: 'Take it out',
		after: (page) =>
			page
				.getByRole('dialog', { name: 'Take store-api out of store-front/main?' })
				.waitFor({ state: 'detached' }),
	},
	{
		name: "the project's last workstream",
		path: '/setup/workstream/admin/main',
		open: (page) => page.getByRole('button', { name: 'Remove', exact: true }).click(),
		dialog: 'Remove admin/main and the admin project?',
		cost: '2 open tasks',
		type: 'rm_workstream',
		command: { type: 'rm_workstream', ref: 'admin/main', confirm: true },
		action: 'Remove workstream',
		after: (page) => page.waitForURL((url) => url.pathname === '/setup'),
	},
	{
		name: 'trash empty',
		path: '/setup/settings',
		open: (page) => page.getByRole('button', { name: 'Empty now' }).click(),
		dialog: 'Empty the trash?',
		cost: 'deleted for good',
		type: 'trash_empty',
		command: { type: 'trash_empty', confirm: true },
		action: 'Empty the trash',
		after: (page) => page.getByText('empty', { exact: true }).waitFor(),
	},
	{
		name: 'clean',
		path: '/setup/settings',
		open: (page) => page.getByRole('button', { name: 'Clean up' }).click(),
		dialog: "Clean up what's left behind?",
		cost: 'an old check: /Users/dev/.crew/checks/store-api.json',
		type: 'clean',
		command: { type: 'clean', confirm: true },
		action: 'Clean up',
		after: (page) =>
			page.getByRole('dialog', { name: "Clean up what's left behind?" }).waitFor({
				state: 'detached',
			}),
	},
	{
		name: 'import --replace',
		path: '/setup/import',
		open: async (page) => {
			await page.getByLabel('Export file').setInputFiles(writeBundle());
			await page.getByText(/^Already here · /).click();
			await page
				.locator('[data-project="store-front"]')
				.getByRole('button', { name: 'Replace mine' })
				.click();
			await page.getByRole('button', { name: 'Import 1 item' }).click();
		},
		dialog: 'Replace store-front?',
		cost: 'its checkout and workstreams stay',
		type: 'import_project',
		command: {
			type: 'import_project',
			bundle: '',
			name: 'store-front',
			replace: true,
			confirm: true,
		},
		action: 'Replace and import',
		after: (page) => page.getByRole('heading', { name: 'Imported' }).waitFor(),
	},
	{
		name: 'uninstall (keep)',
		path: '/setup/settings',
		open: (page) => page.getByRole('button', { name: 'Uninstall crew…' }).click(),
		dialog: 'Uninstall crew?',
		cost: '~/.crew stays',
		type: 'uninstall',
		command: { type: 'uninstall', mode: 'keep', confirm: true },
		action: 'Uninstall',
		typed: 'uninstall',
		after: (page) => page.locator('h1', { hasText: 'crew is uninstalled' }).waitFor(),
	},
];

describe('every removal asks first, with what it costs', () => {
	it.each(REMOVALS.map((removal) => [removal.name, removal] as const))(
		'%s: the cost shows, nothing runs before the confirm, then exactly its command',
		async (_, removal) => {
			removal.arrange?.();
			const { context, page } = await open(removal.path);
			await removal.open(page);
			const dialog = page.getByRole('dialog', { name: removal.dialog });

			await dialog.getByText(removal.cost).first().waitFor({ timeout: 5000 });
			expect(commandsOf(removal.type)).toEqual([]);
			// One click, one dry run: the page and its dialog share the read, a re-render never repeats it.
			await Bun.sleep(300);
			const dryRuns = server.crew.calls
				.map((call) => call.command)
				.filter((command) => command.type.endsWith('_dry_run'))
				.map((command) => JSON.stringify(command));
			expect(dryRuns.length).toBe(new Set(dryRuns).size);

			const confirm = dialog.getByRole('button', { name: removal.action, exact: true });

			if (removal.typed) {
				expect(await confirm.isDisabled()).toBe(true);
				await dialog.getByLabel(`Type ${removal.typed} to confirm`).fill(removal.typed);
			}

			await confirm.click();
			await removal.after(page);

			const ran = commandsOf(removal.type);

			expect(ran).toHaveLength(1);
			expect(
				ran.map((command) => ('bundle' in command ? { ...command, bundle: '' } : command)),
			).toEqual([removal.command]);
			await context.close();
		},
		20_000,
	);
});

describe("another machine's crew, when it cannot answer", () => {
	const VM1 = { id: 'vm1', host: 'dev@vm1', name: 'Build box' };

	afterEach(() => {
		server.store.dispatch({ type: 'machines', machines: [] });
	});

	it.each([
		[
			'an older release',
			{ reason: 'remote_outdated' as const, version: '4.1.0' },
			'vm1 runs an older crew that cannot do this yet — it updates from this Mac (it runs crew 4.1.0)',
		],
		['out of reach', { reason: 'offline' as const }, 'vm1 is out of reach'],
	])(
		'%s → the board says so, in words',
		async (_, failure, line) => {
			server.store.dispatch({ type: 'machines', machines: [VM1] });
			server.crew.failMachine('vm1', failure);
			const { context, page } = await open('/setup?on=vm1');

			await page.locator('.result-line.bad', { hasText: line }).waitFor({ timeout: 5000 });
			await context.close();
		},
		20_000,
	);
});

describe('machines and settings', () => {
	const VM1 = { id: 'vm1', host: 'dev@vm1', name: 'Build box' };

	afterEach(() => {
		server.store.dispatch({ type: 'machines', machines: [] });
	});

	it('a machine renamed, then removed: each its command, run on this Mac', async () => {
		server.store.dispatch({ type: 'machines', machines: [VM1] });
		const { context, page } = await open('/setup/machine?on=vm1');
		await page.getByRole('button', { name: 'Rename' }).click();
		await page.getByLabel('Machine name').fill('Build server');
		await page.locator('form.inline-form').getByRole('button', { name: 'Rename' }).click();
		await waitUntil(() => commandsOf('machines_rename').length === 1);
		expect(commandsOf('machines_rename')).toEqual([
			{ type: 'machines_rename', id: 'vm1', name: 'Build server' },
		]);
		expect(server.crew.calls.find((call) => call.command.type === 'machines_rename')?.machine).toBe(
			'local',
		);
		expect(server.crew.machines.local?.voiceMachines.find((row) => row.id === 'vm1')?.name).toBe(
			'Build server',
		);

		await page.getByRole('button', { name: 'Remove machine' }).click();
		const dialog = page.getByRole('dialog', { name: 'Remove Build box?' });
		await dialog.getByText('Nothing on the machine is deleted').waitFor({ timeout: 5000 });
		expect(commandsOf('machines_rm')).toEqual([]);
		await dialog.getByRole('button', { name: 'Remove machine' }).click();
		await page.waitForURL('**/setup?on=vm1');
		expect(commandsOf('machines_rm')).toEqual([{ type: 'machines_rm', id: 'vm1', confirm: true }]);
		await context.close();
	}, 20_000);

	it("a remote machine's settings → no Update and no uninstall, and no update check anywhere", async () => {
		server.store.dispatch({ type: 'machines', machines: [VM1] });
		const { context, page } = await open('/setup/settings?on=vm1');
		await page.getByText('crew on Build box.').waitFor({ timeout: 5000 });
		await waitUntil(() =>
			server.crew.calls.some(
				(call) => call.machine === 'vm1' && call.command.type === 'config_show',
			),
		);
		expect(await page.getByRole('button', { name: 'Update', exact: true }).count()).toBe(0);
		expect(await page.getByRole('button', { name: 'Uninstall crew…' }).count()).toBe(0);
		expect(server.crew.calls.filter((call) => call.command.type === 'update_check')).toEqual([]);
		// Backups and a restore are the main machine's: it restores the others itself.
		expect(await page.locator('[aria-label="Backups"]').count()).toBe(0);
		expect(server.crew.calls.filter((call) => call.command.type === 'ls_backups')).toEqual([]);
		await context.close();
	}, 20_000);

	it('workspaces from before crew 2.0 → Migrate, with its plan; gone once moved', async () => {
		const local = server.crew.machines.local;

		if (local) {
			local.flatWorkspaces = ['legacy'];
		}

		const { context, page } = await open('/setup/settings');
		await page.getByText('1 project has the flat layout').waitFor({ timeout: 5000 });
		await page.getByRole('button', { name: 'Migrate', exact: true }).click();
		const dialog = page.getByRole('dialog', { name: 'Migrate to workstreams?' });
		await dialog.getByText('legacy: ~/.crew/workspaces/legacy → legacy/main').waitFor({
			timeout: 5000,
		});
		expect(commandsOf('migrate')).toEqual([]);

		await dialog.getByRole('button', { name: 'Migrate' }).click();
		await page.getByText('1 project has the flat layout').waitFor({
			state: 'detached',
			timeout: 5000,
		});
		expect(commandsOf('migrate')).toEqual([{ type: 'migrate', confirm: true }]);
		await context.close();
	}, 20_000);

	it("this machine's fields → config set for what changed; trust → what the other device opens", async () => {
		const { context, page } = await open('/setup/settings');
		const ip = page.getByRole('textbox', { name: 'Server IP' });
		await expect(ip.inputValue()).resolves.toBeDefined();
		await page.waitForFunction(
			() =>
				(document.querySelector('.cfg-grid input') as HTMLInputElement | null)?.value ===
				'192.168.1.20',
		);
		// A port at its default reads empty, the placeholder says which; a set one reads as set.
		const https = page.getByRole('textbox', { name: 'HTTPS port' });
		expect(await https.inputValue()).toBe('');
		expect(await https.getAttribute('placeholder')).toBe('443 (default)');
		expect(await page.getByRole('textbox', { name: 'HTTP port' }).inputValue()).toBe('80');
		await ip.fill('10.0.0.9');
		await page.getByRole('button', { name: 'Save' }).click();
		await waitUntil(() => commandsOf('config_set').length === 1);
		expect(commandsOf('config_set')).toEqual([
			{ type: 'config_set', key: 'server_ip', value: '10.0.0.9' },
		]);

		await page.getByRole('button', { name: 'Trust on other devices' }).click();
		await page
			.getByText('On the other device, open http://192.168.1.20/crew-ca.pem')
			.waitFor({ timeout: 5000 });
		expect(commandsOf('proxy_trust')).toEqual([{ type: 'proxy_trust' }]);
		await context.close();
	}, 20_000);

	// crew clean lists one prune row per pool repo whether or not git has anything to prune, so
	// those rows never make Left behind say there is something to clear.
	const leftBehind = (page: Page) =>
		page.locator('.box-row').filter({ has: page.locator('b', { hasText: 'Left behind' }) });

	it('only prune rows → Left behind has nothing to clear, Clean up is off', async () => {
		const local = server.crew.machines.local;

		if (local) {
			local.cleanDryRun = [
				{ kind: 'prune', path: '/Users/dev/.crew/projects/store-api', removed: false },
				{ kind: 'prune', path: '/Users/dev/code/store-front', removed: false },
			];
		}

		const { context, page } = await open('/setup/settings');
		await waitUntil(() => commandsOf('clean_dry_run').length > 0);
		await leftBehind(page).getByText('nothing to clear').waitFor({ timeout: 5000 });
		expect(await leftBehind(page).getByRole('button', { name: 'Clean up' }).isDisabled()).toBe(
			true,
		);
		await context.close();
	}, 20_000);

	it('prune rows beside a check → one thing to clear, and the confirm lists only the check', async () => {
		const local = server.crew.machines.local;

		if (local) {
			local.cleanDryRun = [
				{ kind: 'prune', path: '/Users/dev/.crew/projects/store-api', removed: false },
				{ kind: 'check', path: '/Users/dev/.crew/checks/store-api.json', removed: false },
				{ kind: 'prune', path: '/Users/dev/code/store-front', removed: false },
			];
		}

		const { context, page } = await open('/setup/settings');
		await leftBehind(page).getByText('1 thing crew can clear').waitFor({ timeout: 5000 });
		await leftBehind(page).getByRole('button', { name: 'Clean up' }).click();
		const dialog = page.getByRole('dialog', { name: "Clean up what's left behind?" });
		await dialog.locator('ul.cost li').first().waitFor({ timeout: 5000 });
		expect(await dialog.locator('ul.cost li').allInnerTexts()).toEqual([
			'an old check: /Users/dev/.crew/checks/store-api.json',
		]);
		expect(commandsOf('clean')).toEqual([]);
		await context.close();
	}, 20_000);

	it('backups: the list, Back up now, and a restore said whole before it runs', async () => {
		const { context, page } = await open('/setup/settings');
		const section = page.locator('[aria-label="Backups"]');
		const rows = section.locator('[data-backup]');
		await rows.first().waitFor({ timeout: 5000 });
		expect(await rows.count()).toBe(2);
		expect(await rows.first().innerText()).toContain('crew 8.0.0 · 3 files · 51 KB');

		await section.getByRole('button', { name: 'Back up now' }).click();
		await waitUntil(() => commandsOf('backup').length === 1);
		await section.getByText('✓ Backed up.').waitFor({ timeout: 5000 });
		await waitUntil(() => commandsOf('ls_backups').length === 2);
		await rows.nth(2).waitFor({ timeout: 5000 });

		await section
			.locator('[data-backup="20261201-093000-7.0.6"]')
			.getByRole('button', { name: 'Restore…' })
			.click();
		const dialog = page.getByRole('dialog', { name: 'Restore 20261201-093000-7.0.6?' });
		await dialog
			.getByText('workstreams made since, removed: store-front/latency')
			.waitFor({ timeout: 5000 });
		expect(await dialog.innerText()).toContain("Restoring stops crew's server");
		expect(await dialog.innerText()).toContain('then reconnects on the old version');
		expect(commandsOf('restore_dry_run')).toEqual([
			{ type: 'restore_dry_run', backup: '20261201-093000-7.0.6' },
		]);
		expect(commandsOf('restore')).toEqual([]);

		await dialog.getByRole('button', { name: 'Restore', exact: true }).click();
		await section
			.getByText(/Restoring 20261201-093000-7\.0\.6\. crew's server is stopping now/)
			.waitFor({
				timeout: 5000,
			});
		expect(commandsOf('restore')).toEqual([
			{ type: 'restore', backup: '20261201-093000-7.0.6', confirm: true },
		]);
		await context.close();
	}, 20_000);

	it("a new release → Update → Restart crew's server", async () => {
		const { context, page } = await open('/setup/settings');
		await page.getByText('crew 4.2.0 is out').waitFor({ timeout: 5000 });
		await page.getByRole('button', { name: 'Update', exact: true }).click();
		await page.getByText('crew 4.2.0 is installed').waitFor({ timeout: 5000 });
		await page.getByRole('button', { name: "Restart crew's server" }).click();
		await waitUntil(() => commandsOf('server_restart').length === 1);
		expect(commandsOf('update')).toEqual([{ type: 'update' }]);
		expect(server.crew.calls.every((call) => call.machine === 'local')).toBe(true);
		await context.close();
	}, 20_000);
});

describe('"Always open Chat"', () => {
	const ALWAYS = { 'crew.alwaysVoice': '1' };

	it('a fresh load of / → Chat; the crew mark still shows Home', async () => {
		const { context, page } = await open('/', undefined, ALWAYS);
		await page.waitForURL((url) => url.pathname.startsWith('/chat'), { timeout: 5000 });
		await page.getByRole('button', { name: 'crew chat' }).click();
		await page.waitForURL((url) => url.pathname === '/');
		await page.locator('main[aria-label="Home"]').waitFor({ timeout: 5000 });
		await Bun.sleep(300);
		expect(new URL(page.url()).pathname).toBe('/');
		await context.close();
	}, 20_000);

	it('a link to Set up → Set up, never redirected', async () => {
		const { context, page } = await open('/setup', undefined, ALWAYS);
		await page.locator('.matrix').waitFor({ timeout: 5000 });
		await Bun.sleep(300);
		expect(new URL(page.url()).pathname).toBe('/setup');
		await context.close();
	}, 20_000);

	it('a first run → Chat all the same; Home, one click away, is the first run', async () => {
		server.crew.reset('empty');
		server.store.dispatch({ type: 'set_onboarded', onboarded: false });
		const { context, page } = await open('/', undefined, ALWAYS);
		await page.waitForURL((url) => url.pathname === '/chat', { timeout: 5000 });
		await page.getByRole('button', { name: 'crew Chat' }).click();
		await page.getByRole('button', { name: /Set it up step by step/ }).waitFor({ timeout: 5000 });
		await context.close();
	}, 20_000);

	// Turned off in Settings → Opening crew (voice-os-settings.test.ts).
	it('turned off → / is Home again', async () => {
		const { context, page } = await open('/', undefined, { 'crew.alwaysVoice': '0' });
		await page.locator('main[aria-label="Home"]').waitFor({ timeout: 5000 });
		await Bun.sleep(300);
		expect(new URL(page.url()).pathname).toBe('/');
		await context.close();
	}, 20_000);
});

describe('the way in, and a server that goes away', () => {
	it('without signing in → the "Open crew from a terminal" card, no state', async () => {
		const context = await browser.newContext();
		const page = await context.newPage();
		page.on('pageerror', (error) => pageErrors.push(error.message));
		await page.goto(server.url('/'));

		await page.getByText('Open crew from a terminal').waitFor({ timeout: 10_000 });
		expect(await page.locator('main[aria-label="Home"]').count()).toBe(0);
		await context.close();
	}, 20_000);

	it("crew's server stops under Set up → the banner says how to start it; it reconnects, and clicks reach the new server", async () => {
		const first = startPageServer({ store: server.store });
		const port = first.gateway.port;
		const context = await browser.newContext({ reducedMotion: 'reduce' });
		const page = await context.newPage();
		page.on('pageerror', (error) => pageErrors.push(error.message));
		await page.goto(first.loginUrl());
		await page.goto(first.url('/setup/chat'));
		await page.getByLabel('Reply to setup').waitFor({ timeout: 5000 });
		first.stop();
		const banner = page.locator('.conn', { hasText: "crew's server stopped" });
		await banner.waitFor({ timeout: 5000 });
		expect(await banner.innerText()).toContain('run crew in a terminal');

		const restarted = startPageServer({ store: server.store, port });

		try {
			await banner.waitFor({ state: 'detached', timeout: 15_000 });
			await page.getByLabel('Reply to setup').fill('is it back?');
			await page.getByLabel('Reply to setup').press('Enter');
			await waitUntil(() => restarted.received.some((action) => action.type === 'send'));
		} finally {
			await context.close();
			restarted.stop();
		}
	}, 40_000);

	it("Open in Chat while crew's server is away → stays until it is back, and the session is activated", async () => {
		const first = startPageServer({ store: server.store });
		const port = first.gateway.port;
		const context = await browser.newContext({ reducedMotion: 'reduce' });
		const page = await context.newPage();
		page.on('pageerror', (error) => pageErrors.push(error.message));
		await page.goto(first.loginUrl());
		await page.goto(first.url('/setup/workstream/store-front/main'));
		const openInChat = page.getByRole('button', { name: 'Open in Chat' });
		await openInChat.waitFor({ timeout: 5000 });
		first.stop();
		await page.locator('.conn').waitFor({ timeout: 5000 });
		await openInChat.click();
		// Longer than the wait for a session that is not listed yet
		await Bun.sleep(5_500);
		expect(new URL(page.url()).pathname).toBe('/setup/workstream/store-front/main');

		const restarted = startPageServer({ store: server.store, port });

		try {
			await waitUntil(
				() => restarted.received.some((action) => action.type === 'activate'),
				15_000,
			);
		} finally {
			await context.close();
			restarted.stop();
		}
	}, 40_000);
});

describe('at phone width', () => {
	it('the board fits 390 wide: the table scrolls inside its box, the page never sideways', async () => {
		const { context, page } = await open('/setup/repos', { width: 390, height: 844 });
		await page.locator('tr[data-project="store-api"]').waitFor({ timeout: 5000 });

		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
		expect(
			await page
				.locator('.matrix-wrap')
				.evaluate((element) => element.scrollWidth > element.clientWidth),
		).toBe(true);
		await context.close();
	}, 20_000);
});
