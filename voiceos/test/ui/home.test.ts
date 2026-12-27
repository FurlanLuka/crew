// Home in a real browser: what its rows open, what needs you beside them, and the same on a phone.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { Page } from 'playwright';
import { SETUP_REF } from '../../src/shared/machine-ref.js';
import { NO_KEYS } from '../support/scripted-os.js';
import { API, FRONT } from './os-seed.js';
import {
	bigCard,
	h,
	listOverflow,
	openQuiet,
	registerHarness,
	sayTo,
	sideCard,
	turnVoiceOn,
	useEmptyServer,
	useFreshServer,
	waitForTitle,
} from './voice-os-harness.js';
import { PAGE_PHONE_KEY } from './page-server.js';

setDefaultTimeout(20_000);
registerHarness();

const PHONE = { width: 390, height: 844 };
const TITLE = 'What you can do';

const crewBox = (page: Page) => bigCard(page).locator('.os-box textarea');

const wayOf = (page: Page, words: string) =>
	bigCard(page).locator('.home-group .os-row-btn', { hasText: words });

describe('Home', () => {
	useFreshServer('test');

	it('each row opens what it says: its session, its tasks, its dev servers, the start card', async () => {
		const { context, page } = await openQuiet('/');

		await waitForTitle(page, TITLE);

		for (const [words, card] of [
			['new task in', 'Tasks'],
			['dev servers', 'Dev servers'],
			['what needs me', 'Needs you'],
			['Start a session', 'Start a session'],
		] as const) {
			await wayOf(page, words).click();
			await sideCard(page, card).waitFor();
			// One card beside at a time: its own column gives way.
			expect(await sideCard(page, 'Now').count()).toBe(0);
			await sideCard(page, card)
				.getByRole('button', { name: `Close ${card}`, exact: true })
				.last()
				.click();
			await sideCard(page, 'Now').waitFor();
		}

		await wayOf(page, `open ${FRONT}`).click();
		await waitForTitle(page, FRONT);
		await context.close();
	});

	it('what needs you opens the session that answers it; more waiting shows at once', async () => {
		const { context, page } = await openQuiet('/');
		const now = sideCard(page, 'Now');

		await now.getByRole('heading', { name: '5 things need you' }).waitFor();
		h.server.store.dispatch({
			type: 'ask_opened',
			ask: {
				id: 'home-q',
				ref: API,
				at: 1,
				kind: 'question',
				input: {},
				questions: [
					{
						question: 'Which Redis?',
						multiSelect: false,
						options: [{ label: 'The one on :6379' }],
					},
				],
			},
		});
		await now.getByRole('heading', { name: '6 things need you' }).waitFor();
		await now.getByRole('button', { name: /Which Redis/ }).click();
		await waitForTitle(page, API);
		await context.close();
	});

	it('Add another repo → its words wait in Setup’s box, nothing sent', async () => {
		const { context, page } = await openQuiet('/');

		await waitForTitle(page, TITLE);
		await wayOf(page, 'Add another repo').click();
		await waitForTitle(page, 'Setup');
		expect(await crewBox(page).inputValue()).toBe('Add another repo: ');
		expect(h.server.store.state.sessions[SETUP_REF]?.stream ?? []).toEqual([]);
		await context.close();
	});

	it('Settings, then the gear again with nothing behind it → Home', async () => {
		const { context, page } = await openQuiet('/chat/settings');

		await waitForTitle(page, 'Settings');
		await page.getByRole('button', { name: 'Settings', exact: true }).click();
		await waitForTitle(page, TITLE);
		await context.close();
	});

	it('at phone width: one column, what needs you first, nothing cut', async () => {
		const { context, page } = await openQuiet('/', PHONE);

		await waitForTitle(page, '5 things need you');
		const needs = await bigCard(page).getByRole('region', { name: 'needs you' }).boundingBox();
		const can = await bigCard(page).getByRole('region', { name: TITLE }).boundingBox();

		expect(needs && can && needs.y < can.y).toBe(true);
		expect(await page.locator('.home-side').count()).toBe(0);
		expect(await listOverflow(page)).toEqual([]);
		await context.close();
	});
});

describe('Home, talked to', () => {
	useFreshServer();

	it('what its rows say is what opens them', async () => {
		const { context, page } = await openQuiet('/');

		await waitForTitle(page, TITLE);

		for (const [words, card] of [
			['dev servers', 'Dev servers'],
			['what needs me', 'Needs you'],
		] as const) {
			await wayOf(page, words).waitFor();
			await sayTo(page, words);
			await sideCard(page, card).waitFor({ timeout: 5000 });
		}

		await sayTo(page, 'show my workstreams');
		await waitForTitle(page, 'Workstreams');
		await context.close();
	});

	it('heard aloud: its dev servers beside it, and home again from a session', async () => {
		const { context, page } = await openQuiet('/');

		await waitForTitle(page, TITLE);
		await turnVoiceOn(page);
		await h.os.speak('Dev servers.');
		await sideCard(page, 'Dev servers').waitFor({ timeout: 5000 });

		await wayOf(page, `open ${FRONT}`).click();
		await waitForTitle(page, FRONT);
		await h.os.speak('Go home.');
		await waitForTitle(page, TITLE);
		await context.close();
	});
});

describe('Home without voice', () => {
	useFreshServer('describe', NO_KEYS);

	it('rows read as buttons, not as things to say', async () => {
		const { context, page } = await openQuiet('/');

		await waitForTitle(page, TITLE);
		expect(await bigCard(page).locator('.home-grid').innerText()).not.toContain('“');
		expect(await page.getByRole('button', { name: 'Everything you can say' }).count()).toBe(0);
		await wayOf(page, 'What needs you').waitFor();
		await context.close();
	});
});

describe('Home with nothing set up', () => {
	useEmptyServer();

	it('on the Mac → the setup again; on a phone → Setup, never the setup', async () => {
		h.server.store.dispatch({ type: 'set_first_run', firstRun: 'done' });
		const mac = await openQuiet('/');

		await waitForTitle(mac.page, TITLE);
		await mac.page.getByRole('button', { name: /Set up your first project/ }).click();
		await mac.page.getByRole('heading', { name: 'Welcome to crew' }).waitFor();
		await mac.context.close();

		const context = await h.browser.newContext({ viewport: PHONE });
		const phone = await context.newPage();

		await phone.goto(h.server.url(`/phone/${PAGE_PHONE_KEY}`));
		await phone.getByRole('button', { name: /^Keep using it in/ }).click();
		await phone.getByRole('button', { name: /Set up your first project/ }).click();
		await waitForTitle(phone, 'Setup');
		expect(await crewBox(phone).inputValue()).toBe('Set up my first project: ');
		expect(h.server.store.state.firstRun).toBe('done');
		await context.close();
	});
});
