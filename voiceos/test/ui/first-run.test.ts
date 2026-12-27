// crew's first run in a real browser: the row over the page leads from an empty crew to the first
// project's own session. The test plays Crew: it runs the commands its Claude would, against the fake
// crew, and the page reads how far they are.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { Page } from 'playwright';
import type { SetupCommand } from '../../src/crew/commands.js';
import { SETUP_REF } from '../../src/shared/machine-ref.js';
import { NO_KEYS } from '../support/scripted-os.js';
import {
	bigCard,
	h,
	listOverflow,
	open,
	openQuiet,
	registerHarness,
	sessionIdOf,
	sideCard,
	turnVoiceOn,
	useEmptyServer,
	waitForTitle,
	waitUntil,
} from './voice-os-harness.js';

// The page asks crew every few seconds.
setDefaultTimeout(40_000);
registerHarness();

const REF = 'store-front/main';
const FIRST_ASK = 'Find the repos on this Mac and help me set up the first one';
const PHONE = { width: 390, height: 844 };
const HOME = 'What you can do';

const row = (page: Page) => page.getByRole('region', { name: 'First project setup' });
const nowAt = (page: Page) => row(page).locator('[aria-current="step"]');
const crewBox = (page: Page) => bigCard(page).locator('.os-box textarea');

const atStep = (page: Page, title: string, says: string | RegExp) =>
	nowAt(page).filter({ hasText: title }).filter({ hasText: says }).waitFor({ timeout: 15_000 });

const dispatch: typeof h.server.store.dispatch = (input) => h.server.store.dispatch(input);

const crewWorks = () => dispatch({ type: 'turn_started', ref: SETUP_REF });

const crewRests = () => dispatch({ type: 'turn_ended', ref: SETUP_REF, costUsd: 0, text: 'Done.' });

const runAsCrew = async (command: SetupCommand) => {
	const reply = await h.server.crew.runCrew('local', command);

	expect(reply).toMatchObject({ kind: 'ran', result: { code: 0 } });
};

const addRepo = async () => {
	await runAsCrew({
		type: 'add_project',
		name: 'store-front',
		url: 'git@github.com:acme/store-front.git',
	});
	await runAsCrew({ type: 'add_workstream', ref: REF, repos: ['store-front'] });
	await h.server.refreshWorktrees();
};

const addServer = () =>
	runAsCrew({
		type: 'dev_add',
		project: 'store-front',
		name: 'web',
		cmd: 'npm run dev',
		port: 5173,
	});

const serverIs = (state: 'starting' | 'running' | 'died') =>
	dispatch({
		type: 'dev_servers',
		ref: REF,
		servers: [{ name: 'web', port: 5173, url: 'http://localhost:5173', state, detail: '' }],
		isSettled: true,
	});

const begin = async (page: Page) => {
	await page.getByRole('heading', { name: 'Welcome to crew' }).waitFor();
	await page.getByRole('button', { name: "Skip, I'll type" }).click();
	await waitForTitle(page, 'Setup');
};

const isTimeToTalk = (page: Page) => atStep(page, 'Talk to Claude', /store-front\S* is ready/);

const openProject = async (page: Page) => {
	await isTimeToTalk(page);
	await row(page).getByRole('button', { name: 'Open store-front' }).click();
	await isInSession(page);
};

// A crew command of its Claude's, as its stream shows it.
const crewRan = (command: string) => {
	dispatch({ type: 'tool', ref: SETUP_REF, name: 'Bash', summary: `run ${command}` });
	dispatch({ type: 'tool_result', ref: SETUP_REF, ok: true, summary: 'ok' });
};

const listSaid = () =>
	(h.server.store.state.sessions[SETUP_REF]?.stream ?? []).flatMap((item) =>
		item.kind === 'user' ? [item.text] : [],
	);

// The server knows that the setup is on: Crew's card tells it a beat after it opens.
const isSettingUpKnown = () =>
	waitUntil(() =>
		h.os.received.some(
			(message) =>
				message.type === 'report' && message.panes.some(({ result }) => result.isAlone === true),
		),
	);

// The server knows the row's button, so its words press it.
const isNextKnown = () =>
	waitUntil(() =>
		h.os.received.some(
			(message) =>
				message.type === 'report' &&
				message.panes.some(({ result }) => result.actions.some(({ id }) => id === 'setup_next')),
		),
	);

const isInSession = async (page: Page) => {
	await bigCard(page).locator('h2', { hasText: 'store-front' }).waitFor({ timeout: 15_000 });
	await row(page).getByText('You can now talk to Claude about store-front').waitFor();
};

describe('the first run', () => {
	useEmptyServer(NO_KEYS);

	it('from nothing to the project’s session: its checks beside Setup, then its button', async () => {
		const { context, page } = await openQuiet('/');

		await atStep(page, 'Get ready', 'Claude Code');
		await begin(page);
		await waitUntil(() => h.server.store.state.firstRun === 'underway');
		// Nothing leads away but the row: the wordmark is no button, and there is no gear.
		expect(await page.locator('.os-top button').count()).toBe(0);
		expect(await page.locator('.os-rail').count()).toBe(0);
		expect(await page.getByRole('button', { name: 'Add the voice keys' }).count()).toBe(0);

		await atStep(page, 'Add your first repo', 'Tell Setup which repo');
		// Nothing is put in it unasked.
		expect(await crewBox(page).inputValue()).toBe('');
		await bigCard(page).getByRole('button', { name: FIRST_ASK }).click();
		await waitUntil(() => listSaid().includes(FIRST_ASK));
		crewWorks();
		await atStep(page, 'Add your first repo', 'Setup is on it');

		const checks = sideCard(page, 'Checks');

		crewRan('crew add repo store-front git@github.com:acme/store-front.git');
		await checks.getByRole('region', { name: 'store-front' }).waitFor();
		await checks.locator('[data-check="added"][data-state="running"]').waitFor();
		await addRepo();
		await checks.locator('[data-check="added"][data-state="ok"]').waitFor();
		crewRan(`crew add workstream ${REF} store-front`);
		await addServer();
		await checks
			.getByRole('region', { name: REF })
			.locator('[data-check="install"][data-state="ok"]')
			.waitFor({ timeout: 15_000 });
		await atStep(page, 'Dev server', /looking for one|finishing up/);
		serverIs('running');
		await atStep(page, 'Dev server', 'Setup is finishing up');
		await checks.locator('[data-check="running"][data-state="ok"]').waitFor();
		crewRests();
		await isTimeToTalk(page);
		await row(page)
			.getByText(/Added store-front/)
			.waitFor();
		await row(page).getByText('web is running').waitFor();
		// Nothing opens by itself: Crew's last words are there to read.
		await page.waitForTimeout(2500);
		await waitForTitle(page, 'Setup');
		await openProject(page);
		await waitUntil(() => h.server.store.state.firstRun === 'done');
		// The whole page is back.
		await page.getByRole('button', { name: 'crew Chat' }).waitFor();

		const more = bigCard(page).getByText('Does your project have more repos?');

		await more.waitFor();
		await row(page).getByRole('button', { name: 'Close' }).click();
		await row(page).waitFor({ state: 'detached' });
		await more.waitFor({ state: 'detached' });
		await bigCard(page).getByText('Explain how this repo is laid out').waitFor();

		await page.reload();
		await bigCard(page).locator('h2', { hasText: 'store-front' }).waitFor();
		expect(await row(page).count()).toBe(0);

		// A suggestion pressed twice is sent once.
		await bigCard(page)
			.getByRole('button', { name: 'Run the tests and tell me what fails' })
			.dblclick();
		await bigCard(page).locator('.line.user').waitFor();
		await page.waitForTimeout(300);
		expect(
			h.server.store.state.sessions[REF]?.stream.filter((item) => item.kind === 'user'),
		).toHaveLength(1);
		await context.close();
	});

	it('no dev server → says so and how to add one; Continue without one ends in the session', async () => {
		const { context, page } = await openQuiet('/');

		await begin(page);
		await addRepo();
		await atStep(page, 'Dev server', 'None found, which is fine');
		await row(page).getByRole('button', { name: 'Continue without one' }).click();
		await isInSession(page);
		// Leaving that session puts the closing words away.
		await page.getByRole('button', { name: 'crew Chat' }).click();
		await waitForTitle(page, 'Sessions');
		expect(await row(page).count()).toBe(0);
		await context.close();
	});

	it('a dev server that stopped → said, and it opens all the same', async () => {
		const { context, page } = await openQuiet('/');

		await begin(page);
		await addRepo();
		await addServer();
		serverIs('died');
		await atStep(page, 'Dev server', 'web stopped');
		await row(page)
			.getByRole('button', { name: /Open store-front\S* anyway/ })
			.click();
		await isInSession(page);
		await context.close();
	});

	it('the project removed before it was opened → back to the first repo, never a dead button', async () => {
		const { context, page } = await openQuiet('/');

		await begin(page);
		await addRepo();
		await addServer();
		serverIs('running');
		await isTimeToTalk(page);
		await runAsCrew({ type: 'rm_workstream', ref: REF, confirm: true });
		dispatch({ type: 'worker_exited', ref: REF, error: null });
		dispatch({ type: 'worktrees', worktrees: [] });
		await atStep(page, 'Add your first repo', 'Tell Setup which repo');
		expect(await row(page).getByRole('button', { name: /^Open/ }).count()).toBe(0);
		await context.close();
	});

	it('its install fails → the row stays on the repo; installed again → on', async () => {
		h.server.crew.failInstall('store-front');
		const { context, page } = await openQuiet('/');

		await begin(page);
		await addRepo();
		await atStep(page, 'Add your first repo', /store-front\S* did not install/);
		await runAsCrew({ type: 'setup_rerun', ref: REF });
		await atStep(page, 'Dev server', 'None found');
		await context.close();
	});

	it('reloaded at each step → goes on where it was, the box empty', async () => {
		const { context, page } = await openQuiet('/');

		await begin(page);
		await page.reload();
		await atStep(page, 'Add your first repo', 'Tell Setup which repo');
		await bigCard(page).getByRole('button', { name: FIRST_ASK }).click();
		await bigCard(page).locator('.line.user').waitFor();
		crewWorks();
		crewRests();
		await page.reload();
		await atStep(page, 'Add your first repo', 'Tell Setup which repo');
		expect(await crewBox(page).inputValue()).toBe('');

		await addRepo();
		await atStep(page, 'Dev server', 'None found');
		await page.reload();
		await atStep(page, 'Dev server', 'None found');

		await addServer();
		serverIs('running');
		await isTimeToTalk(page);
		await page.reload();
		await openProject(page);
		await context.close();
	});

	it('Skip setup, at the start and midway → Home, and never again after a reload', async () => {
		const { context, page } = await openQuiet('/');

		await page.getByRole('button', { name: 'Skip setup' }).click();
		await waitForTitle(page, HOME);
		await waitUntil(() => h.server.store.state.firstRun === 'done');

		// Changed their mind: Home has it, and it starts over.
		await page.getByRole('button', { name: /Set up your first project/ }).click();
		await begin(page);
		await atStep(page, 'Add your first repo', 'Tell Setup which repo');
		await row(page).getByRole('button', { name: 'Skip setup' }).click();
		await waitForTitle(page, HOME);
		await waitUntil(() => h.server.store.state.firstRun === 'done');
		await page.reload();
		await waitForTitle(page, HOME);
		expect(await row(page).count()).toBe(0);
		await context.close();
	});

	it('Skip setup after starting it again → Home, not the address the page was opened at', async () => {
		dispatch({ type: 'set_first_run', firstRun: 'done' });
		const { context, page } = await openQuiet('/chat/settings');

		await waitForTitle(page, 'Settings');
		await page.getByRole('button', { name: 'crew Chat' }).click();
		await page.getByRole('button', { name: HOME }).click();
		await page.getByRole('button', { name: /Set up your first project/ }).click();
		await page.getByRole('heading', { name: 'Welcome to crew' }).waitFor();
		await page.getByRole('button', { name: 'Skip setup' }).click();
		await waitForTitle(page, HOME);
		await page.waitForTimeout(500);
		await waitForTitle(page, HOME);
		await context.close();
	});

	it('Chat in use → never covered by a setup begun in another tab', async () => {
		dispatch({ type: 'set_first_run', firstRun: 'done' });
		const { context, page } = await openQuiet('/chat/settings');

		await waitForTitle(page, 'Settings');
		dispatch({ type: 'set_first_run', firstRun: 'underway' });
		const read = page.waitForResponse('**/api/v1/os');

		await page.evaluate(() => window.dispatchEvent(new Event('focus')));
		expect(await (await read).json()).toMatchObject({ isSettingUp: true });
		await page.waitForTimeout(300);
		await waitForTitle(page, 'Settings');
		expect(await row(page).count()).toBe(0);
		await context.close();
	});

	it('its last card closed → Setup comes back, as long as the setup is on', async () => {
		const { context, page } = await openQuiet('/');

		await begin(page);
		await atStep(page, 'Add your first repo', 'Tell Setup which repo');
		await h.os.closeAll(await sessionIdOf(page));
		await waitForTitle(page, 'Setup');

		await context.close();
	});

	it('skipped, and that could not be saved → asked again after a reload', async () => {
		const { context, page } = await openQuiet('/');

		await begin(page);
		await page.route('**/api/v1/onboarded', (route) => route.abort());
		await row(page).getByRole('button', { name: 'Skip setup' }).click();
		await waitForTitle(page, HOME);
		await page.unroute('**/api/v1/onboarded');
		await page.reload();
		await atStep(page, 'Add your first repo', 'Tell Setup which repo');
		await context.close();
	});

	it('Get ready follows Claude Code by itself: installed, then signed in', async () => {
		h.server.claude.status = { isInstalled: false, isSignedIn: null };
		const { context, page } = await openQuiet('/');

		await page.getByText('Install Claude Code first').waitFor();
		h.server.claude.status = { isInstalled: true, isSignedIn: false };
		await page.getByText('Sign in to Claude Code').first().waitFor({ timeout: 10_000 });
		h.server.claude.status = { isInstalled: true, isSignedIn: true };
		await page.getByText('Installed and signed in').first().waitFor({ timeout: 10_000 });
		await context.close();
	});

	it('Claude Code cannot be asked → it goes on all the same', async () => {
		h.server.claude.status = null;
		const { context, page } = await openQuiet('/');

		await begin(page);
		await atStep(page, 'Add your first repo', /./);
		await context.close();
	});

	it('neither step could be saved → it goes on, and Chat opens all the same', async () => {
		const { context, page } = await openQuiet('/');

		await page.route('**/api/v1/first-run', (route) => route.abort());
		await page.route('**/api/v1/onboarded', (route) => route.abort());
		await begin(page);
		await atStep(page, 'Add your first repo', 'Tell Setup which repo');
		await row(page).getByRole('button', { name: 'Skip setup' }).click();
		await waitForTitle(page, HOME);
		await context.close();
	});

	it('an address naming another card meanwhile → Setup all the same', async () => {
		const { context, page } = await openQuiet('/chat/settings');

		await begin(page);
		await page.goto(h.server.url('/chat/repos'));
		await waitForTitle(page, 'Setup');
		await atStep(page, 'Add your first repo', 'Tell Setup which repo');
		await context.close();
	});

	it('no Claude Code → how to get it, and the row says so; there meanwhile → Setup starts', async () => {
		h.server.claude.status = { isInstalled: false, isSignedIn: null };
		const { context, page } = await openQuiet('/');

		await page.getByText('Install Claude Code first').waitFor();
		expect(await bigCardCommands(page)).toEqual([
			'curl -fsSL https://claude.ai/install.sh | bash',
			'claude',
		]);
		await page.getByRole('button', { name: "Skip, I'll type" }).click();
		await waitForTitle(page, 'Setup');
		await atStep(page, 'Add your first repo', 'Get Claude Code ready first');
		await row(page).locator('[data-state="undone"]', { hasText: 'Get ready' }).waitFor();

		// Crew's conversation has begun: how to get it stays under it.
		dispatch({ type: 'assistant_text', ref: SETUP_REF, text: 'Which repo?' });
		await bigCard(page).getByText('Which repo?').first().waitFor();
		await bigCard(page).getByText('Install Claude Code first').waitFor();

		dispatch({ type: 'worker_exited', ref: SETUP_REF, error: 'Claude Code is not installed.' });
		h.server.effects.length = 0;
		h.server.claude.status = { isInstalled: true, isSignedIn: true };
		await waitUntil(() => h.server.effects.includes('worker_start'), 10_000);
		await atStep(page, 'Add your first repo', 'Tell Setup which repo');
		await row(page).locator('[data-state="done"]', { hasText: 'Get ready' }).waitFor();
		await bigCard(page).getByText('Install Claude Code first').waitFor({ state: 'detached' });
		await context.close();
	});

	it('a key added there goes to crew alone, never to the tab’s session', async () => {
		const { context, page } = await openQuiet('/');
		const soniox = page.locator('[data-key="soniox"]');

		await soniox.getByRole('button', { name: 'Add key for Soniox' }).click();
		await soniox.locator('input').fill('soniox-secret');
		await soniox.getByRole('button', { name: 'Save' }).click();
		await waitUntil(() => h.server.crew.calls.some(({ command }) => command.type === 'keys_set'));
		expect(JSON.stringify(h.os.received)).not.toContain('soniox-secret');
		await context.close();
	});

	it('at phone width every step fits', async () => {
		h.server.claude.status = { isInstalled: false, isSignedIn: null };
		const { context, page } = await openQuiet('/', PHONE);

		await page.getByText('Install Claude Code first').waitFor();
		expect(await listOverflow(page)).toEqual([]);
		h.server.claude.status = { isInstalled: true, isSignedIn: true };
		await begin(page);
		await atStep(page, 'Add your first repo', 'Tell Setup which repo');
		expect(await listOverflow(page)).toEqual([]);
		await addRepo();
		await atStep(page, 'Dev server', 'None found');
		expect(await listOverflow(page)).toEqual([]);
		await row(page).getByRole('button', { name: 'Continue without one' }).click();
		await isInSession(page);
		expect(await listOverflow(page)).toEqual([]);
		await context.close();
	});
});

const bigCardCommands = (page: Page) => page.locator('.setup-ready code').allInnerTexts();

describe('the first run, talked to', () => {
	useEmptyServer();

	it('words said that also name a page → go to Setup, and nothing opens over it', async () => {
		const { context, page } = await openQuiet('/');

		await page.getByRole('button', { name: 'Continue', exact: true }).click();
		await waitForTitle(page, 'Setup');
		await turnVoiceOn(page);
		await isSettingUpKnown();
		await h.os.speak('Show my repos.');
		await waitUntil(() => listSaid().includes('Show my repos.'), 10_000);
		await waitForTitle(page, 'Setup');
		await context.close();
	});

	it('the setup skipped → the same words open the page again', async () => {
		const { context, page } = await openQuiet('/');

		await page.getByRole('button', { name: 'Continue', exact: true }).click();
		await waitForTitle(page, 'Setup');
		await isSettingUpKnown();
		await row(page).getByRole('button', { name: 'Skip setup' }).click();
		await waitForTitle(page, HOME);
		await page.goto(h.server.url(`/chat/session/${SETUP_REF}`));
		await waitForTitle(page, 'Setup');
		await turnVoiceOn(page);
		await h.os.speak('Show my repos.');
		await waitForTitle(page, 'Repos');
		await context.close();
	});

	it.each(['Open store-front.', 'Open it.', 'Can you open the store front? Main.'])(
		'ready, "%s" said → its session opens',
		async (words) => {
			const { context, page } = await openQuiet('/');

			await page.getByRole('button', { name: 'Continue', exact: true }).click();
			await waitForTitle(page, 'Setup');
			await turnVoiceOn(page);
			await addRepo();
			await addServer();
			serverIs('running');
			await isTimeToTalk(page);
			await isNextKnown();
			await h.os.speak(words);
			await isInSession(page);
			expect(listSaid()).toEqual([]);
			await context.close();
		},
	);

	it('ready, words that are not the button’s own: asked to open it → it opens; only naming it → for Setup', async () => {
		const { context, page } = await openQuiet('/');

		await page.getByRole('button', { name: 'Continue', exact: true }).click();
		await waitForTitle(page, 'Setup');
		await turnVoiceOn(page);
		await addRepo();
		await addServer();
		serverIs('running');
		await isTimeToTalk(page);
		await waitUntil(() =>
			h.os.received.some(
				(message) =>
					message.type === 'report' &&
					message.panes.some(({ result }) =>
						result.actions.some(({ id, said }) => id === 'setup_next' && said !== undefined),
					),
			),
		);
		await h.os.speak('The store front should open on port 4300.');
		await waitUntil(() => listSaid().includes('The store front should open on port 4300.'), 10_000);
		await waitForTitle(page, 'Setup');
		// At work on those words, Crew would be who "open" is for.
		crewRests();
		// Words said within a second of a message go on with it.
		await page.waitForTimeout(1_500);
		await h.os.speak('Can you open that store front project now?');
		await isInSession(page);
		await context.close();
	});

	it('no dev server, "Continue without one" said → its session opens', async () => {
		const { context, page } = await openQuiet('/');

		await page.getByRole('button', { name: 'Continue', exact: true }).click();
		await waitForTitle(page, 'Setup');
		await turnVoiceOn(page);
		await addRepo();
		await atStep(page, 'Dev server', 'None found');
		await isNextKnown();
		// An answer to Crew, never the button.
		await h.os.speak('Go on.');
		await waitUntil(() => listSaid().includes('Go on.'), 10_000);
		await waitForTitle(page, 'Setup');
		// Words said within a second of a message go on with it.
		await page.waitForTimeout(1_500);
		await h.os.speak('Continue without one.');
		await isInSession(page);
		await context.close();
	});

	it('a setup command during a dictation → no card takes its words; it ends → the checks open', async () => {
		const { context, page } = await open('/');

		await page.getByRole('button', { name: 'Continue', exact: true }).click();
		await waitForTitle(page, 'Setup');
		await bigCard(page).locator('.os-mic').click();
		await bigCard(page).locator('.os-dictation').waitFor();
		await h.os.speak('Use the store front.');
		crewWorks();
		crewRan('crew check repo store-front --wait');
		await page.waitForTimeout(1000);
		expect(await sideCard(page, 'Checks').count()).toBe(0);
		expect(await crewBox(page).inputValue()).toBe('Use the store front.');
		await bigCard(page).locator('.os-mic').click();
		await sideCard(page, 'Checks').waitFor();
		await context.close();
	});

	it('the project is ready during a dictation → its words stay, and Open waits for it to end', async () => {
		const { context, page } = await open('/');

		await page.getByRole('button', { name: 'Continue', exact: true }).click();
		await waitForTitle(page, 'Setup');
		await bigCard(page).locator('.os-mic').click();
		await bigCard(page).locator('.os-dictation').waitFor();
		await h.os.speak('Use the store front.');
		await page.waitForFunction(
			() =>
				document.querySelector<HTMLTextAreaElement>('.os-box textarea')?.value ===
				'Use the store front.',
		);
		await addRepo();
		await addServer();
		serverIs('running');
		await isTimeToTalk(page);
		await row(page).getByRole('button', { name: 'Open store-front' }).click();
		await row(page).getByText('Opens once you send or cancel').waitFor();
		await page.waitForTimeout(2500);
		await waitForTitle(page, 'Setup');
		expect(await crewBox(page).inputValue()).toBe('Use the store front.');
		await bigCard(page).locator('.os-mic').click();
		await isInSession(page);
		await context.close();
	});
});
