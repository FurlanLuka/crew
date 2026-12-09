// The Voice OS tab's asks, blocked calls, queued words and confirmations, each test on a fresh seed.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import { COOKIE_NAME } from '../../src/gateway/auth.js';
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

describe('asks', () => {
	useFreshServer('test');

	it('a plan approved from the card is the pane’s action, through the API; the card follows the event', async () => {
		const { context, page } = await open(`/os/session/${API}`);
		const sheet = page.getByRole('region', { name: 'plan' });

		await sheet.waitFor({ timeout: 5000 });
		await sheet.getByRole('button', { name: 'Approve · auto mode', exact: true }).click();
		await waitUntil(() => h.server.effects.includes('resolve_ask'));
		expect(
			h.genui.received.some(
				(message) => message.type === 'run_action' && message.actionId === 'approve_plan',
			),
		).toBe(true);
		h.server.store.dispatch({ type: 'ask_closed', askId: 'ask-plan' });
		await sheet.waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	});

	it('Deny clicked with no reason → denied once, never asked for words', async () => {
		const { context, page } = await open(`/os/session/${FRONT}`);
		const sheet = page.getByRole('region', { name: 'permission' });
		const answers: unknown[] = [];

		page.on('request', (request) => {
			if (request.url().endsWith('/asks/ask-perm/answer')) {
				answers.push(request.postDataJSON());
			}
		});
		await sheet.waitFor({ timeout: 5000 });
		await sheet.getByRole('button', { name: 'Deny', exact: true }).click();
		await waitUntil(() => answers.length > 0);
		await sheet.waitFor({ state: 'detached', timeout: 5000 });
		expect(answers).toEqual([{ kind: 'permission', decision: 'deny' }]);
		expect(h.genui.received.filter((message) => message.type === 'run_action')).toHaveLength(1);
		expect(await page.locator('.os-turn', { hasText: 'What should it say?' }).count()).toBe(0);
		await context.close();
	});

	it('an ask answered elsewhere first → its refusal said, the card gone', async () => {
		h.server.store.dispatch({ type: 'ask_closed', askId: 'ask-plan' });
		h.server.store.dispatch({
			type: 'ask_opened',
			ask: {
				id: 'ask-race',
				ref: API,
				at: Date.now(),
				kind: 'command',
				command: 'clear',
				text: '/clear',
			},
		});

		const { context, page } = await open(`/os/session/${API}`);
		const confirm = page.locator('.sheet', { hasText: 'Clear the conversation?' });

		await confirm.waitFor({ timeout: 5000 });
		await page.route('**/api/v1/asks/ask-race/answer', async (route) => {
			// Another device answers between this page's look and its click.
			h.server.store.dispatch({ type: 'answer_command', askId: 'ask-race', isApproved: false });
			await route.continue();
		});
		// The sheet is the confirmation: its button answers, nothing asks again.
		await confirm.getByRole('button', { name: 'Clear' }).click();
		expect(await page.getByRole('alertdialog', { name: 'Confirm' }).count()).toBe(0);
		await page.locator('.os-toast', { hasText: 'already answered' }).waitFor({ timeout: 5000 });
		await confirm.waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	});

	it('words sent from the box go straight to the session, never through the session server', async () => {
		const { context, page } = await open(`/os/session/${SIGNALS}`);
		const box = page.getByRole('textbox', { name: /Message to/ });

		await box.fill('and the DST switch too');
		await box.press('Enter');
		await waitUntil(() =>
			sessionOf(SIGNALS).queue.some((queued) => queued.text === 'and the DST switch too'),
		);
		await page.waitForFunction(() => document.querySelector('textarea')?.value === '');
		expect(h.genui.said).toEqual([]);
		await context.close();
	});

	it('a file alone, sent while it still uploads → it goes once it is in', async () => {
		const { context, page } = await open(`/os/session/${SIGNALS}`);
		let release: () => void = () => undefined;
		const uploaded = new Promise<void>((resolve) => {
			release = resolve;
		});

		await page.route('**/api/attach**', async (route) => {
			await uploaded;
			await route.continue();
		});
		await bigCard(page)
			.locator('input[type="file"]')
			.setInputFiles({ name: 'shot.png', mimeType: 'image/png', buffer: Buffer.from('png') });
		await bigCard(page).getByRole('button', { name: 'Send', exact: true }).click();
		await bigCard(page).getByText('sending once uploaded…').waitFor({ timeout: 5000 });

		release();
		await waitUntil(() =>
			sessionOf(SIGNALS).queue.some((queued) =>
				queued.attachments?.some((file) => file.name === 'shot.png'),
			),
		);
		await context.close();
	});

	it('queued words: Send now asks for them now; Take back removes them', async () => {
		const { context, page } = await open(`/os/session/${SIGNALS}`);
		const queued = page.getByRole('region', { name: 'queued' });

		await queued.waitFor({ timeout: 5000 });
		const [sentNow] = await Promise.all([
			page.waitForResponse((response) => response.url().endsWith('/send-now')),
			queued.getByRole('button', { name: 'Send now' }).click(),
		]);

		expect(sentNow.status()).toBe(202);

		await queued.getByRole('button', { name: 'Take back' }).click();
		await waitUntil(() => sessionOf(SIGNALS).queue.length === 0);
		await queued.waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	});

	it('a blocked call: Allow once lets it through, Leave it blocked drops it', async () => {
		const { context, page } = await open(`/os/session/${SIGNALS}`);
		const blocked = page.getByRole('region', { name: 'denied' });

		await blocked.waitFor({ timeout: 5000 });
		await blocked.getByRole('button', { name: 'Allow once' }).click();
		await waitUntil(() => h.server.store.state.denials.length === 0);
		await blocked.waitFor({ state: 'detached', timeout: 5000 });

		h.server.store.dispatch({
			type: 'denied',
			ref: SIGNALS,
			toolName: 'Bash',
			summary: 'rm -rf build',
		});
		await blocked.waitFor({ timeout: 5000 });
		// The pane offers the new call's answers once its report reaches the session server; a click
		// before that is refused there as out of date.
		await waitUntil(() =>
			h.genui.received.some(
				(message) =>
					message.type === 'report' &&
					message.panes.some((pane) =>
						pane.result.actions.some((action) => action.args.verb === 'dismiss'),
					),
			),
		);
		await blocked.getByRole('button', { name: 'Leave it blocked' }).click();
		await waitUntil(() => h.server.store.state.denials.length === 0);
		await blocked.waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	});

	it('a button that comes with a live report, clicked at once → it runs, never refused as stale', async () => {
		const { context, page } = await open(`/os/session/${SIGNALS}`);
		const blocked = page.getByRole('region', { name: 'denied' });

		await blocked.waitFor({ timeout: 5000 });
		await blocked.getByRole('button', { name: 'Allow once' }).click();
		await blocked.waitFor({ state: 'detached', timeout: 5000 });

		h.server.store.dispatch({
			type: 'denied',
			ref: SIGNALS,
			toolName: 'Bash',
			summary: 'rm -rf dist',
		});
		// No wait for the report: the card holds the click until its report has gone (PaneView.tsx).
		await blocked.getByRole('button', { name: 'Leave it blocked' }).click();
		await waitUntil(() => h.server.store.state.denials.length === 0);
		await blocked.waitFor({ state: 'detached', timeout: 5000 });
		expect(await page.locator('.os-turn', { hasText: 'changed before your click' }).count()).toBe(
			0,
		);
		await context.close();
	});

	it('a confirmation takes the focus, and Esc cancels it', async () => {
		const { context, page } = await open(`/os/session/${API}%231`);

		await waitForTitle(page, 'Order export CSV');
		await bigCard(page).getByRole('button', { name: 'Close task' }).click();
		const confirm = page.getByRole('alertdialog', { name: 'Confirm' });

		await confirm.getByRole('button', { name: 'Cancel' }).waitFor({ timeout: 5000 });
		await page.waitForFunction(() => document.activeElement?.classList.contains('os-confirm-no'));
		await page.keyboard.press('Escape');
		await confirm.waitFor({ state: 'detached', timeout: 5000 });
		expect(h.server.effects.includes('crew_task')).toBe(false);
		await context.close();
	});

	it("closing a task waits for a yes, then shows its workstream's session in its place", async () => {
		const { context, page } = await open(`/os/session/${API}%231`);

		await waitForTitle(page, 'Order export CSV');
		await bigCard(page).getByRole('button', { name: 'Close task' }).click();
		const confirm = page.getByRole('alertdialog', { name: 'Confirm' });

		await confirm
			.getByText('Close task #1 Order export CSV?', { exact: false })
			.waitFor({ timeout: 5000 });
		expect(h.server.effects.includes('worker_stop')).toBe(false);
		await confirm.getByRole('button', { name: 'Yes' }).click();
		await waitForTitle(page, API);
		// A task whose session runs is stopped first; crew closes it once its claim goes.
		await waitUntil(
			() => h.server.effects.includes('worker_stop') || h.server.effects.includes('crew_task'),
		);
		await context.close();
	});
});
