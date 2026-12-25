// Sessions managed from the Voice OS tab: a row's details beside the list, renamed, grouped, stopped;
// a group's card; and one started, on a machine picked first.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { Page } from 'playwright';
import { API, FRONT, NOTES, SIGNALS } from './os-seed.js';
import {
	bigCard,
	h,
	openQuiet,
	registerHarness,
	sayTo,
	sideCard,
	titleOf,
	useFreshServer,
	waitForTitle,
	waitUntil,
} from './voice-os-harness.js';

setDefaultTimeout(20_000);
registerHarness();

const ADMIN = 'vm2:admin/main';
const CREW = 'crew/main';

const state = () => h.server.store.state;

const groupOf = (id: string) => state().groups.find((group) => group.id === id);

const rowOf = (page: Page, ref: string) => bigCard(page).locator(`[data-ref="${ref}"]`);

const shoot = async (page: Page, name: string) => {
	if (process.env.SHOTS) {
		await page.waitForTimeout(400);
		await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
	}
};

const openSessions = async (viewport?: { width: number; height: number }) => {
	const tab = await openQuiet('/chat/sessions', viewport);

	await waitForTitle(tab.page, 'Sessions');

	return tab;
};

const detailsOf = async (page: Page, ref: string) => {
	await rowOf(page, ref).locator('.os-row-press').click();
	const card = page.locator('.os-side');

	await card.getByText('Name', { exact: true }).waitFor({ timeout: 5000 });

	return card;
};

const yes = (page: Page) =>
	page.getByRole('alertdialog').getByRole('button', { name: 'Yes' }).click();

describe('a session’s details', () => {
	useFreshServer('test');

	it('a press anywhere on the row shows them beside the list; Open opens the session', async () => {
		const { context, page } = await openSessions();

		// At the row's far left edge, on its dot: the whole row is the press.
		await rowOf(page, NOTES).click({ position: { x: 6, y: 40 } });
		await page.locator('.os-side').getByText('Name', { exact: true }).waitFor({ timeout: 5000 });
		expect(await titleOf(page)).toStartWith('Sessions');
		expect(await rowOf(page, NOTES).getAttribute('class')).toContain('is-on');
		await shoot(page, 'Manage-details');
		await rowOf(page, NOTES).getByRole('button', { name: 'Open' }).last().click();
		await waitForTitle(page, 'notes');
		await context.close();
	});

	it('renamed → its row and its card say so', async () => {
		const { context, page } = await openSessions();
		const card = await detailsOf(page, NOTES);

		await card.getByRole('button', { name: 'Rename' }).click();
		await card.getByRole('textbox').fill('research');
		await card.getByRole('button', { name: 'Save' }).click();
		await waitUntil(() => state().names[NOTES] === 'research');
		await rowOf(page, NOTES).getByText('research').waitFor({ timeout: 5000 });
		await card.getByRole('heading', { name: 'research' }).waitFor({ timeout: 5000 });
		await context.close();
	});

	it('put in a group → in it', async () => {
		const { context, page } = await openSessions();
		const card = await detailsOf(page, NOTES);

		await card.getByRole('button', { name: 'work', exact: true }).click();
		await waitUntil(() => groupOf('g1')?.refs.includes(NOTES) ?? false);
		await context.close();
	});

	it('taken out of a pair → it says the group ends, and only a yes does it', async () => {
		const { context, page } = await openSessions();
		const card = await detailsOf(page, FRONT);

		await card.getByRole('button', { name: 'None', exact: true }).click();
		await page.getByRole('alertdialog').getByText('so work ends').waitFor({ timeout: 5000 });
		expect(groupOf('g1')).toBeDefined();
		await yes(page);
		await waitUntil(() => groupOf('g1') === undefined);
		await context.close();
	});

	it('deactivated → stopped, its details stay and activate it again', async () => {
		const { context, page } = await openSessions();
		const card = await detailsOf(page, NOTES);

		await card.getByRole('button', { name: 'Deactivate' }).click();
		await waitUntil(() => !state().active.includes(NOTES));
		await card.getByRole('button', { name: 'Activate', exact: true }).click();
		await waitUntil(() => state().active.includes(NOTES));
		await context.close();
	});

	it('on a phone the details come from the bottom, over the list', async () => {
		const { context, page } = await openSessions({ width: 390, height: 844 });

		await detailsOf(page, NOTES);
		const card = page.getByRole('dialog');
		const box = await card.boundingBox();

		expect(Math.round(box?.width ?? 0)).toBeGreaterThan(360);
		// As tall as what it holds: it ends right under its last item.
		const last = await card.locator('.os-side-body > *').last().boundingBox();
		const slack = (box?.y ?? 0) + (box?.height ?? 0) - ((last?.y ?? 0) + (last?.height ?? 0));

		expect(slack).toBeLessThan(40);
		await shoot(page, 'Manage-details-phone');
		await page.locator('.os-scrim').click({ position: { x: 100, y: 20 } });
		await card.waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	});
});

describe('a group', () => {
	useFreshServer('test');

	it('its name opens its card: renamed, one taken out, all deactivated after a yes', async () => {
		const { context, page } = await openSessions();

		await bigCard(page).locator('.os-lbl-btn', { hasText: 'ops' }).click();
		const card = page.locator('.os-side');

		await card.getByRole('button', { name: 'Rename' }).click();
		await shoot(page, 'Manage-group');
		await card.getByRole('textbox').fill('infra');
		await card.getByRole('button', { name: 'Save' }).click();
		await waitUntil(() => groupOf('g2')?.name === 'infra');
		await card.getByRole('button', { name: /^Deactivate both/ }).click();
		await yes(page);
		await waitUntil(() => !state().active.includes(SIGNALS) && !state().active.includes(ADMIN));
		await card.getByText('This group is gone.', { exact: true }).waitFor({ timeout: 5000 });
		await context.close();
	});
});

describe('starting a session', () => {
	useFreshServer('test');

	it('the machine first, an offline one dimmed; one of its inactive sessions activated and opened', async () => {
		const { context, page } = await openSessions();

		await bigCard(page).getByRole('button', { name: 'Start a session' }).click();
		const card = sideCard(page, 'Start a session');

		await card.locator('[data-machine="vm2"]').waitFor({ timeout: 5000 });
		expect(await card.locator('[data-machine="vm2"]').isDisabled()).toBe(true);
		await shoot(page, 'Manage-start');
		await card.locator('[data-machine="local"]').click();
		await card.getByRole('button', { name: `Activate ${CREW}` }).waitFor({ timeout: 5000 });
		await shoot(page, 'Manage-start-here');
		await card.getByRole('button', { name: `Activate ${CREW}` }).click();
		await waitForTitle(page, CREW);
		expect(state().active).toContain(CREW);
		await context.close();
	});

	it('a new plain one in a folder, named → made, listed, opened', async () => {
		const { context, page } = await openSessions();

		await bigCard(page).getByRole('button', { name: 'Start a session' }).click();
		const card = sideCard(page, 'Start a session');

		await card.locator('[data-machine="local"]').click();
		await card.getByRole('textbox', { name: 'Folder' }).fill('/Users/dev/research');
		await card.getByRole('textbox', { name: 'Name' }).fill('cart research');
		await card.getByRole('button', { name: 'Start', exact: true }).click();
		await waitForTitle(page, 'cart research');
		await context.close();
	});

	it('a folder that is not there → why, and nothing opens', async () => {
		const { context, page } = await openSessions();

		await bigCard(page).getByRole('button', { name: 'Start a session' }).click();
		const card = sideCard(page, 'Start a session');

		await card.locator('[data-machine="local"]').click();
		await card.getByRole('textbox', { name: 'Folder' }).fill('/Users/dev/missing');
		await card.getByRole('button', { name: 'Start', exact: true }).click();
		await page.getByText('no folder /Users/dev/missing').first().waitFor({ timeout: 5000 });
		expect(await titleOf(page)).toStartWith('Sessions');
		await context.close();
	});

	// crew takes `ms` to make one, however the page asks.
	const slowly = (page: Page, ms: number) =>
		page.route('**/api/v1/sessions', async (route) => {
			if (route.request().method() === 'POST') {
				await Bun.sleep(ms);
			}

			await route.continue();
		});

	const startPlain = async (page: Page, name: string) => {
		await bigCard(page).getByRole('button', { name: 'Start a session' }).click();
		const card = sideCard(page, 'Start a session');

		await card.locator('[data-machine="local"]').click();
		await card.getByRole('textbox', { name: 'Name' }).fill(name);
		await card.getByRole('button', { name: 'Start', exact: true }).click();
	};

	it('a plain one removed → asked first; after the yes it is gone from the list', async () => {
		const { context, page } = await openSessions();

		await startPlain(page, 'short lived');
		await waitForTitle(page, 'short lived');
		const ref = state().order.find((each) => each.startsWith('chat/') && each !== NOTES) ?? '';

		await sayTo(page, 'show all sessions');
		await waitForTitle(page, 'Sessions');
		const card = await detailsOf(page, ref);

		await card.getByRole('button', { name: 'Remove…' }).click();
		await page.getByRole('alertdialog').getByText('Its folder stays').waitFor({ timeout: 5000 });
		expect(state().sessions[ref]).toBeDefined();
		await yes(page);
		await waitUntil(() => !state().active.includes(ref));
		await page.getByText('Removed short lived').first().waitFor({ timeout: 5000 });
		// crew's list is read again on its own beat.
		h.server.store.dispatch({ type: 'task_handed', ref: `${FRONT}#1` } as never);
		await rowOf(page, ref).waitFor({ state: 'detached', timeout: 5000 });
		await waitUntil(() => state().sessions[ref] === undefined);
		await context.close();
	});

	it('gone elsewhere while crew makes it → it is made, and what is open stays', async () => {
		const { context, page } = await openSessions();

		await slowly(page, 4000);
		await startPlain(page, 'slow one');
		await page.getByText('Still starting slow one').first().waitFor({ timeout: 5000 });
		await rowOf(page, API).getByRole('button', { name: 'Open' }).last().click();
		await waitForTitle(page, API);
		await waitUntil(
			() => state().order.some((ref) => ref.startsWith('chat/') && ref !== NOTES),
			8000,
		);
		await page.waitForTimeout(700);
		expect(await titleOf(page)).toStartWith(API);
		await context.close();
	});

	it('crew slow → Start stays held, and it opens once made', async () => {
		const { context, page } = await openSessions();

		await slowly(page, 4000);
		await startPlain(page, 'late one');
		await page.getByText('Still starting late one').first().waitFor({ timeout: 5000 });
		expect(await page.getByRole('button', { name: 'Starting…' }).isDisabled()).toBe(true);
		await waitForTitle(page, 'late one');
		await context.close();
	});

	it('another activated while crew makes a slow one, and refused → the slow one still opens', async () => {
		const { context, page } = await openSessions();

		await slowly(page, 3000);
		await page.route('**/activate', (route) =>
			route.fulfill({
				status: 503,
				json: { error: { code: 'UNAVAILABLE', message: 'out of reach' } },
			}),
		);
		await startPlain(page, 'patient one');
		await page.getByText('Still starting patient one').first().waitFor({ timeout: 5000 });
		await page.getByRole('button', { name: `Activate ${CREW}` }).click();
		await waitForTitle(page, 'patient one');
		await context.close();
	});

	it('the session already in the big card activated again → it opens once, not over and over', async () => {
		const { context, page } = await openQuiet(`/chat/session/${CREW}`);

		await waitForTitle(page, CREW);
		await sayTo(page, 'start a session');
		const card = sideCard(page, 'Start a session');

		await card.locator('[data-machine="local"]').click();
		await card.getByRole('button', { name: `Activate ${CREW}` }).click();
		await waitUntil(() => state().active.includes(CREW));
		await page.waitForTimeout(500);
		const before = h.os.received.length;

		await page.waitForTimeout(1000);
		expect(h.os.received.length - before).toBeLessThan(4);
		await waitForTitle(page, CREW);
		await context.close();
	});

	it('asked for in words from a session → its card beside it, which stays', async () => {
		const { context, page } = await openQuiet(`/chat/session/${API}`);

		await waitForTitle(page, API);
		await sayTo(page, 'start a session');
		await sideCard(page, 'Start a session').waitFor({ timeout: 5000 });
		await waitForTitle(page, API);
		await context.close();
	});
});
