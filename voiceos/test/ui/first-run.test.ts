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
	sayTo,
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
	await waitForTitle(page, 'Crew');
};

const isInSession = async (page: Page) => {
	await bigCard(page).locator('h2', { hasText: 'store-front' }).waitFor({ timeout: 15_000 });
	await row(page).getByText('You can now talk to Claude about store-front').waitFor();
};

describe('the first run', () => {
	useEmptyServer(NO_KEYS);

	it('from nothing to the project’s session: a repo with a dev server goes on by itself', async () => {
		const { context, page } = await openQuiet('/');

		await atStep(page, 'Get ready', 'Claude Code');
		await begin(page);
		await waitUntil(() => h.server.store.state.firstRun === 'underway');
		// Nothing leads away but the row: the wordmark is no button, and there is no gear.
		expect(await page.locator('.os-top button').count()).toBe(0);
		expect(await page.locator('.os-rail').count()).toBe(0);
		expect(await page.getByRole('button', { name: 'Add the voice keys' }).count()).toBe(0);

		await atStep(page, 'Add your first repo', 'Send what is in the box');
		expect(await crewBox(page).inputValue()).toBe(FIRST_ASK);
		await page.locator('.os[data-guide="send"]').waitFor();
		await bigCard(page).getByRole('button', { name: 'Send', exact: true }).click();
		await waitUntil(
			() =>
				h.server.store.state.sessions[SETUP_REF]?.stream.some(
					(item) => item.kind === 'user' && item.text === FIRST_ASK,
				) ?? false,
		);
		crewWorks();
		await atStep(page, 'Add your first repo', 'Crew is on it');
		expect(await page.locator('.os[data-guide]').count()).toBe(0);

		await addRepo();
		await addServer();
		await atStep(page, 'Dev server', /looking for one|finishing up/);
		serverIs('running');
		await atStep(page, 'Dev server', 'Crew is finishing up');
		crewRests();
		await isInSession(page);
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
		await waitForTitle(page, HOME);
		expect(await row(page).count()).toBe(0);
		await context.close();
	});

	it('a dev server that stopped → said, and Go on works all the same', async () => {
		const { context, page } = await openQuiet('/');

		await begin(page);
		await addRepo();
		await addServer();
		serverIs('died');
		await atStep(page, 'Dev server', 'web stopped');
		await row(page).getByRole('button', { name: 'Go on' }).click();
		await isInSession(page);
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

	it('reloaded at each step → goes on where it was; the sentence is not offered twice', async () => {
		const { context, page } = await openQuiet('/');

		await begin(page);
		await page.reload();
		await atStep(page, 'Add your first repo', 'Send what is in the box');
		expect(await crewBox(page).inputValue()).toBe(FIRST_ASK);
		await bigCard(page).getByRole('button', { name: 'Send', exact: true }).click();
		await bigCard(page).locator('.line.user').waitFor();
		crewWorks();
		crewRests();
		await page.reload();
		await atStep(page, 'Add your first repo', 'Tell Crew which repo');
		expect(await crewBox(page).inputValue()).toBe('');

		await addRepo();
		await atStep(page, 'Dev server', 'None found');
		await page.reload();
		await atStep(page, 'Dev server', 'None found');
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
		await atStep(page, 'Add your first repo', 'Send what is in the box');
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
		await page.getByRole('button', { name: /Set up your first project/ }).click();
		await page.getByRole('heading', { name: 'Welcome to crew' }).waitFor();
		await page.getByRole('button', { name: 'Skip setup' }).click();
		await waitForTitle(page, HOME);
		await page.waitForTimeout(500);
		await waitForTitle(page, HOME);
		await context.close();
	});

	it('set up again after Crew was spoken to → the sentence is offered afresh', async () => {
		dispatch({ type: 'set_first_run', firstRun: 'done' });
		dispatch({ type: 'send', ref: SETUP_REF, text: 'what can you do?' });
		crewWorks();
		crewRests();
		const { context, page } = await openQuiet('/');

		await page.getByRole('button', { name: /Set up your first project/ }).click();
		await begin(page);
		await atStep(page, 'Add your first repo', 'Send what is in the box');
		expect(await crewBox(page).inputValue()).toBe(FIRST_ASK);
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
		await atStep(page, 'Add your first repo', 'Send what is in the box');
		await row(page).getByRole('button', { name: 'Skip setup' }).click();
		await waitForTitle(page, HOME);
		await context.close();
	});

	it('an address naming another card meanwhile → Crew all the same', async () => {
		const { context, page } = await openQuiet('/chat/settings');

		await begin(page);
		await page.goto(h.server.url('/chat/repos'));
		await waitForTitle(page, 'Crew');
		await atStep(page, 'Add your first repo', 'Send what is in the box');
		await context.close();
	});

	it('no Claude Code → how to get it, and the row says so; there meanwhile → Crew starts', async () => {
		h.server.claude.status = { isInstalled: false, isSignedIn: null };
		const { context, page } = await openQuiet('/');

		await page.getByText('Install Claude Code first').waitFor();
		expect(await bigCardCommands(page)).toEqual([
			'curl -fsSL https://claude.ai/install.sh | bash',
			'claude',
		]);
		await page.getByRole('button', { name: "Skip, I'll type" }).click();
		await waitForTitle(page, 'Crew');
		await atStep(page, 'Add your first repo', 'Get Claude Code ready first');
		expect(await page.locator('.os[data-guide]').count()).toBe(0);

		dispatch({ type: 'worker_exited', ref: SETUP_REF, error: 'Claude Code is not installed.' });
		h.server.effects.length = 0;
		h.server.claude.status = { isInstalled: true, isSignedIn: true };
		await waitUntil(() => h.server.effects.includes('worker_start'), 10_000);
		await atStep(page, 'Add your first repo', 'Send what is in the box');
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
		await atStep(page, 'Add your first repo', 'Send what is in the box');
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

	it('a card asked for aloud → opens, and Crew comes back', async () => {
		const { context, page } = await openQuiet('/');

		await page.getByRole('button', { name: 'Continue', exact: true }).click();
		await waitForTitle(page, 'Crew');
		// It shows for a moment only.
		await page.evaluate(() => {
			new MutationObserver(() => {
				if (document.querySelector('.os-pane.is-main h2')?.textContent?.startsWith('Repos')) {
					document.body.dataset.sawRepos = '1';
				}
			}).observe(document.body, { subtree: true, childList: true, characterData: true });
		});
		await sayTo(page, 'show my repos');
		await page.locator('body[data-saw-repos]').waitFor({ state: 'attached' });
		await waitForTitle(page, 'Crew');
		await context.close();
	});

	it('the project is ready during a dictation → its words stay; it ends → the session opens', async () => {
		const { context, page } = await open('/');

		await page.getByRole('button', { name: 'Continue', exact: true }).click();
		await waitForTitle(page, 'Crew');
		await crewBox(page).fill('');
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
		await atStep(page, 'Talk to Claude', 'Opening');
		await page.waitForTimeout(2500);
		await waitForTitle(page, 'Crew');
		expect(await crewBox(page).inputValue()).toBe('Use the store front.');
		await bigCard(page).locator('.os-mic').click();
		await isInSession(page);
		await context.close();
	});
});
