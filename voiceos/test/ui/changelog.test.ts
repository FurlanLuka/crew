// The changelog beside a main session, in a real browser: read, searched, corrected and undone, and the
// way back into the conversation. The fake crew keeps the entries (test/support/fake-changelog.ts).
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { Page } from 'playwright';
import { FRONT } from './os-seed.js';
import {
	h,
	listOverflow,
	openQuiet,
	registerHarness,
	sideCard,
	useFreshServer,
	waitForTitle,
	waitUntil,
} from './voice-os-harness.js';

setDefaultTimeout(20_000);
registerHarness();

const typesAsked = (): string[] => h.server.crew.calls.map((call) => call.command.type);

const entriesOf = (ref: string) => {
	const entries = h.server.crew.machines.local?.changelogs[ref];

	if (!entries) {
		throw new Error(`no changelog of ${ref}`);
	}

	return entries;
};

const openChangelog = async (viewport?: { width: number; height: number }) => {
	const { context, page } = await openQuiet(`/chat/session/${FRONT}`, viewport);

	await waitForTitle(page, 'store-front');
	await page.getByRole('button', { name: 'Changelog', exact: true }).click();
	const list = page.locator('.os-side[aria-label="Changelog"]');

	await list.locator('b', { hasText: 'Settings page' }).waitFor();

	return { context, page, list };
};

const entryCard = (page: Page) => page.locator('.os-side[aria-label="Changelog entry"]');

const undo = (page: Page) =>
	page.locator('.os-toast').getByRole('button', { name: 'Undo' }).last().click();

// SHOTS=<folder>: what the card looks like, to be looked at.
const shoot = async (page: Page, name: string) => {
	if (process.env.SHOTS) {
		await page.screenshot({ path: `${process.env.SHOTS}/changelog-${name}.png` });
	}
};

describe('the changelog', () => {
	useFreshServer('test');

	it('the list → how each stands, with the reason summaries wait', async () => {
		h.server.crew.setAnswer('changelog_ls', {
			ref: FRONT,
			removed: false,
			paused: 'limit',
			entries: entriesOf(FRONT),
		});
		const { context, list } = await openChangelog();

		expect(await list.locator('h4').allInnerTexts()).toEqual(['In progress', 'Done']);
		expect(await list.locator('.cl-done').innerText()).toContain('Merged.');
		expect(await list.locator('.cl-paused').innerText()).toContain('limit is reached');
		await context.close();
	});

	it('unfinished work → one line until opened, and still open on the way back from one', async () => {
		const entry = entriesOf(FRONT).find((each) => each.n === 2);

		if (!entry) {
			throw new Error('the seed has a second entry');
		}

		Object.assign(entry, { state: 'left', active: false });
		const { context, page, list } = await openChangelog({ width: 390, height: 800 });
		const row = list.locator('[data-entry="2"]');

		await list.locator('h4', { hasText: 'Left unfinished 1' }).waitFor();
		expect(await row.count()).toBe(0);
		await shoot(page, 'left-folded-390');
		await list.getByRole('button', { name: 'Show unfinished work' }).click();
		await list.getByRole('button', { name: 'Continue Retry button' }).waitFor();
		await shoot(page, 'left-390');
		expect(await listOverflow(page)).toEqual([]);

		await row.locator('.cl-press').click();
		await entryCard(page).getByRole('button', { name: '← Changelog' }).click();
		await row.waitFor();
		await list.getByRole('button', { name: 'Close Retry button as unfinished' }).click();
		await list.locator('.cl-done[data-entry="2"]', { hasText: 'Unfinished.' }).waitFor();
		await shoot(page, 'left-closed-390');
		await undo(page);
		await list.getByRole('button', { name: 'Hide unfinished work' }).click();
		expect(await row.count()).toBe(0);
		await context.close();
	});

	it('an entry → its steps, the words behind one, and its messages', async () => {
		const { context, page, list } = await openChangelog();

		await list.getByRole('button', { name: 'Phone alerts for asks' }).click();
		const card = entryCard(page);

		await card.getByText('The alerts were merged.').click();
		await card.getByText('#121 Alerts for asks').waitFor();
		await card.getByRole('button', { name: 'Everything recorded (4)' }).click();
		await card.getByText("I'll add alerts for questions first.").waitFor();
		await card.getByRole('button', { name: '← Changelog' }).click();
		await list.locator('b', { hasText: 'Settings page' }).waitFor();
		await context.close();
	});

	it('a long entry → its last steps, the earlier ones folded until asked for', async () => {
		const entry = entriesOf(FRONT).find((each) => each.n === 1);
		const [step] = entry?.steps ?? [];

		if (!entry || !step) {
			throw new Error('the seed has steps');
		}

		entry.steps = Array.from({ length: 40 }, (_, index) => ({
			...step,
			text: `Step ${index + 1}.`,
		}));
		const { context, page, list } = await openChangelog({ width: 390, height: 800 });

		await list.getByRole('button', { name: 'Phone alerts for asks' }).click();
		const card = entryCard(page);

		await card.getByText('Step 40.', { exact: true }).waitFor();
		expect(await card.locator('.cl-step').count()).toBe(5);
		await shoot(page, 'folded-390');
		await card.getByText('last 5 of 40').waitFor();
		await card.getByRole('button', { name: 'Show all' }).click();
		await card.getByText('Step 1.', { exact: true }).waitFor();
		expect(await card.locator('.cl-step').count()).toBe(40);
		expect(await listOverflow(page)).toEqual([]);
		await shoot(page, 'unfolded-390');
		await card.getByRole('button', { name: 'Show fewer' }).click();
		expect(await card.locator('.cl-step').count()).toBe(5);
		await context.close();
	});

	it('open in the conversation → the stream scrolled to the words and marked', async () => {
		const [first] = h.server.store.state.sessions[FRONT]?.stream ?? [];
		const [item] = entriesOf(FRONT).find((entry) => entry.n === 1)?.items ?? [];

		if (first?.kind !== 'user' || !item) {
			throw new Error('the seed begins with a message');
		}

		item.text = first.text;
		item.at = new Date(first.at).toISOString();
		const { context, page, list } = await openChangelog();

		await list.getByRole('button', { name: 'Phone alerts for asks' }).click();
		const card = entryCard(page);

		await card.getByText('You asked for an alert').click();
		await card.getByRole('button', { name: 'Open in the conversation' }).click();
		await page.locator('.stream-item.is-marked', { hasText: 'add stripe checkout' }).waitFor();
		await context.close();
	});

	// A long conversation the page opens on the end of; what the entry's first step was read from.
	const seedLongTalk = (words: string) => {
		const session = h.server.store.state.sessions[FRONT];
		const [item] = entriesOf(FRONT).find((entry) => entry.n === 1)?.items ?? [];

		if (!session || !item) {
			throw new Error('the seed has a session and an entry');
		}

		const at = Date.now() - 60 * 60_000;

		session.stream = Array.from({ length: 170 }, (_, index) => ({
			id: `long-${index}`,
			at: at + index * 1_000,
			kind: 'user' as const,
			text: index === 2 ? 'the very first alert' : `message ${index}`,
		}));
		item.text = words;
		item.at = new Date(
			words === 'the very first alert' ? at + 2_000 : at - 60 * 60_000,
		).toISOString();
	};

	const jumpToFirst = async (
		page: Page,
		list: Awaited<ReturnType<typeof openChangelog>>['list'],
	) => {
		await list.getByRole('button', { name: 'Phone alerts for asks' }).click();
		await entryCard(page).getByText('You asked for an alert').click();
		await entryCard(page).getByRole('button', { name: 'Open in the conversation' }).click();
	};

	it('a moment further back than the page shows → earlier pages loaded until it is there', async () => {
		seedLongTalk('the very first alert');
		const { context, page, list } = await openChangelog();

		await jumpToFirst(page, list);
		await page.locator('.stream-item.is-marked', { hasText: 'the very first alert' }).waitFor();
		await context.close();
	});

	it('a moment the conversation no longer has → says so, and marks nothing', async () => {
		seedLongTalk('gone long ago');
		const { context, page, list } = await openChangelog();

		await jumpToFirst(page, list);
		await page.getByText('That part of the conversation is no longer here.').waitFor();
		expect(await page.locator('.stream-item.is-marked').count()).toBe(0);
		await context.close();
	});

	it('work in progress closed as unfinished from its entry → among the finished ones; Undo → back', async () => {
		const { context, page, list } = await openChangelog({ width: 390, height: 800 });

		await list.getByRole('button', { name: 'Settings page' }).click();
		const card = entryCard(page);

		await card.getByRole('button', { name: 'Close as unfinished' }).click();
		await card.getByText(/^Unfinished · /).waitFor();
		expect(await card.getByRole('button', { name: 'Close as unfinished' }).count()).toBe(0);
		await shoot(page, 'closed-entry-390');
		await undo(page);
		await card.getByText(/^In progress/).waitFor();
		expect(await listOverflow(page)).toEqual([]);
		await context.close();
	});

	it("another workstream's only entry → says whose it is, and nothing to join it with", async () => {
		const [found] = structuredClone(entriesOf(FRONT));

		if (!found || !h.server.crew.machines.local) {
			throw new Error('the seed has entries');
		}

		h.server.crew.machines.local.changelogs['store-front/wrk1'] = [
			{ ...found, n: 1, title: 'Gift cards', state: 'left', active: false },
		];
		const { context, page, list } = await openChangelog();

		await list.getByRole('searchbox').fill('gift');
		await list.getByRole('button', { name: 'Search all of store-front' }).click();
		await list.locator('[data-found="store-front/wrk1#1"]').click();
		const card = entryCard(page);

		await card.getByText('store-front/wrk1').waitFor();
		await card.getByRole('button', { name: 'Rename' }).waitFor();
		expect(await card.getByRole('button', { name: 'Join with another' }).count()).toBe(0);
		await card.getByRole('button', { name: 'Continue', exact: true }).click();
		await page.getByText('Your next message in store-front/wrk1 goes to it.').waitFor();
		await context.close();
	});

	it('a rename → the new title; Undo → the old one back', async () => {
		const { context, page, list } = await openChangelog();

		await list.getByRole('button', { name: 'Retry button' }).click();
		const card = entryCard(page);

		await card.getByRole('button', { name: 'Rename' }).click();
		await card.getByLabel('Title').fill('Retry button fixed');
		await card.getByRole('button', { name: 'Rename' }).click();
		await card.locator('h3', { hasText: 'Retry button fixed' }).waitFor();
		await undo(page);
		await card.locator('h3', { hasText: /^Retry button$/ }).waitFor();
		await context.close();
	});

	it('two entries joined → one, and Undo brings the other back', async () => {
		const { context, page, list } = await openChangelog();

		await list.getByRole('button', { name: 'Retry button' }).click();
		await entryCard(page).getByRole('button', { name: 'Join with another' }).click();
		const join = page.locator('.os-side[aria-label="Join entries"]');

		expect(await join.getByRole('button', { name: 'Join entries', exact: true }).isDisabled()).toBe(
			true,
		);
		await join.getByText('Settings page').click();
		await join.getByRole('button', { name: 'Join entries', exact: true }).click();
		await entryCard(page).locator('h3', { hasText: 'Settings page' }).waitFor();
		expect(entriesOf(FRONT).map((entry) => entry.n)).toEqual([3, 1]);
		await undo(page);
		await waitUntil(() => entriesOf(FRONT).length === 3);
		await context.close();
	});

	it('split at a step → the rest is its own entry; Undo → one again', async () => {
		const { context, page, list } = await openChangelog();

		await list.getByRole('button', { name: 'Phone alerts for asks' }).click();
		const card = entryCard(page);

		await card.getByText('The alerts were merged.').click();
		await card.getByRole('button', { name: 'Split off from here' }).click();
		await waitUntil(() => entriesOf(FRONT).length === 4);
		await card.getByRole('button', { name: 'Everything recorded (1)' }).waitFor();
		await undo(page);
		await waitUntil(() => entriesOf(FRONT).length === 3);
		await context.close();
	});

	it('crew refuses a correction → its words, and the entry as it was', async () => {
		const { context, page, list } = await openChangelog();

		await list.getByRole('button', { name: 'Retry button' }).click();
		const card = entryCard(page);

		await card.getByRole('button', { name: 'Mark as done' }).waitFor();
		h.server.crew.refuseCommand('changelog_done', 'entry 2 is done already');
		await card.getByRole('button', { name: 'Mark as done' }).click();
		await page.getByText('entry 2 is done already').first().waitFor();
		expect(entriesOf(FRONT).find((entry) => entry.n === 2)?.state).toBe('open');
		await context.close();
	});

	it("a removed workstream's entry → read, or deleted, nothing else", async () => {
		const [found] = structuredClone(entriesOf(FRONT));

		if (!found || !h.server.crew.machines.local) {
			throw new Error('the seed has entries');
		}

		const key = 'store-front--old~20261201T093000Z';

		h.server.crew.machines.local.changelogs[key] = [
			{ ...found, n: 1, title: 'Gift cards', state: 'left', active: false },
		];
		const { context, page, list } = await openChangelog();

		await list.getByRole('searchbox').fill('gift');
		await list.getByRole('button', { name: 'Search all of store-front' }).click();
		await list.locator(`[data-found="${key}#1"]`).click();
		const card = entryCard(page);

		await card.getByText('store-front/old, removed').waitFor();
		expect(await card.getByRole('button', { name: 'Rename' }).count()).toBe(0);
		await card.getByRole('button', { name: 'Delete…' }).waitFor();
		await context.close();
	});

	it('delete → asks, and only a yes deletes', async () => {
		const { context, page, list } = await openChangelog();

		await list.getByRole('button', { name: 'Phone alerts for asks' }).click();
		await entryCard(page).getByRole('button', { name: 'Delete…' }).click();
		const ask = page.getByRole('alertdialog');

		await ask.getByRole('button', { name: 'Cancel' }).click();
		expect(typesAsked()).not.toContain('changelog_rm');
		await entryCard(page).getByRole('button', { name: 'Delete…' }).click();
		await ask.getByRole('button', { name: 'Yes' }).click();
		await list.locator('b', { hasText: 'Settings page' }).waitFor();
		expect(entriesOf(FRONT).map((entry) => entry.n)).toEqual([3, 2]);
		await context.close();
	});

	it('an entry added by hand → in progress at the top', async () => {
		const { context, list } = await openChangelog();

		await list.getByRole('button', { name: 'Add entry' }).click();
		await list.getByLabel('What are you working on?').fill('Billing page');
		await list.getByRole('button', { name: 'Add', exact: true }).click();
		await list.locator('.cl-card', { hasText: 'Billing page' }).waitFor();
		await context.close();
	});

	it('nothing here → widened to the project, and kept over a look at what it found', async () => {
		const [found] = structuredClone(entriesOf(FRONT));

		if (!found || !h.server.crew.machines.local) {
			throw new Error('the seed has entries');
		}

		h.server.crew.machines.local.changelogs['store-front/wrk1'] = [
			{ ...found, n: 1, title: 'Gift cards' },
		];
		const { context, page, list } = await openChangelog();

		await list.getByRole('searchbox').fill('gift');
		await list.getByText('Nothing matches. Try fewer words.').waitFor();
		await list.getByRole('button', { name: 'Search all of store-front' }).click();
		const row = list.locator('[data-found="store-front/wrk1#1"]');

		await row.waitFor();
		expect(await row.innerText()).toContain('store-front/wrk1');
		await row.click();
		await entryCard(page).locator('h3', { hasText: 'Gift cards' }).waitFor();
		await entryCard(page).getByRole('button', { name: '← Changelog' }).click();
		await row.waitFor();
		expect(await list.getByRole('searchbox').inputValue()).toBe('gift');

		await list.getByRole('button', { name: 'Everywhere', exact: true }).click();
		await list.getByText('build-box is offline').waitFor();
		await context.close();
	});

	it('crew refuses the read → its line, never an empty changelog', async () => {
		h.server.crew.refuseCommand('changelog_ls', 'store-front/main: changelog.json cannot be read');
		const { context, page } = await openQuiet(`/chat/session/${FRONT}`);

		await waitForTitle(page, 'store-front');
		await page.getByRole('button', { name: 'Changelog', exact: true }).click();
		const card = sideCard(page, 'Changelog');

		await card.locator('.result-line.bad', { hasText: 'cannot be read' }).waitFor();
		expect(await card.getByText('Nothing here yet').count()).toBe(0);
		await context.close();
	});

	it('earlier conversations → how far back, then followed on the list until stopped', async () => {
		const { context, page, list } = await openChangelog({ width: 390, height: 800 });

		await list.getByRole('button', { name: 'Add earlier conversations' }).click();
		const card = page.locator('.os-side[aria-label="Earlier conversations"]');

		await card.getByRole('button', { name: 'Add 1 conversation', exact: true }).waitFor();
		await card.getByText('All of them').click();
		await shoot(page, 'earlier-390');
		expect(await listOverflow(page)).toEqual([]);
		await card.getByRole('button', { name: 'Add 2 conversations' }).click();
		await list.getByText('Reading earlier conversations: 0 of 2 read').waitFor();
		await shoot(page, 'reading-390');
		expect(await listOverflow(page)).toEqual([]);
		await list.getByRole('button', { name: 'Stop', exact: true }).click();
		await list.getByRole('button', { name: 'Add earlier conversations' }).waitFor();
		expect(typesAsked()).toContain('changelog_backfill_stop');
		await context.close();
	});

	it('earlier conversations → the last 30 days unless told otherwise', async () => {
		const { context, page, list } = await openChangelog();

		await list.getByRole('button', { name: 'Add earlier conversations' }).click();
		await page
			.locator('.os-side[aria-label="Earlier conversations"]')
			.getByRole('button', { name: 'Add 1 conversation', exact: true })
			.click();
		await list.getByText('Reading earlier conversations: 0 of 1 read').waitFor();
		expect(h.server.crew.calls.map((call) => call.command)).toContainEqual(
			expect.objectContaining({ type: 'changelog_backfill', ref: FRONT, since: '30d' }),
		);
		await context.close();
	});

	it('some could not be read → the list says how many, and offers them again', async () => {
		h.server.crew.setAnswer('changelog_ls', {
			ref: FRONT,
			removed: false,
			paused: '',
			backfill: { at: '2026-12-01T11:00:00Z', total: 3, read: 1, failed: 2, left: 0 },
			entries: entriesOf(FRONT),
		});
		const { context, page, list } = await openChangelog({ width: 390, height: 800 });

		await list.getByText('2 earlier conversations could not be read.').waitFor();
		await shoot(page, 'unreadable-390');
		expect(await listOverflow(page)).toEqual([]);
		await list.getByRole('button', { name: 'Try again' }).click();
		await page.locator('.os-side[aria-label="Earlier conversations"]').waitFor();
		await context.close();
	});

	it('summaries paused → an entry with newer work says so too', async () => {
		const entries = entriesOf(FRONT).map((entry) => ({ ...entry, unread: 2 }));

		h.server.crew.setAnswer('changelog_ls', {
			ref: FRONT,
			removed: false,
			paused: 'limit',
			entries,
		});
		Object.assign(entriesOf(FRONT)[0] ?? {}, { unread: 2 });
		const { context, page, list } = await openChangelog();

		await list.getByRole('button', { name: entries[0]?.title ?? '' }).click();
		await entryCard(page).getByText('limit is reached').waitFor();
		await context.close();
	});

	it.each([1440, 390])('%i wide → nothing cut, nothing sideways', async (width) => {
		const { context, page, list } = await openChangelog({ width, height: 800 });
		await shoot(page, `list-${width}`);

		expect(await listOverflow(page)).toEqual([]);

		await list.getByRole('button', { name: 'Phone alerts for asks' }).click();
		await entryCard(page).getByText('The alerts were merged.').click();
		await shoot(page, `entry-${width}`);
		expect(await listOverflow(page)).toEqual([]);
		await context.close();
	});
});
