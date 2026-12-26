// Chat's asks, blocked calls, queued words and confirmations, each test on a fresh seed.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { Page } from 'playwright';
import { API, FRONT, SIGNALS } from './os-seed.js';
import {
	bigCard,
	h,
	open,
	registerHarness,
	sessionOf,
	useFreshServer,
	waitForTitle,
	waitUntil,
} from './voice-os-harness.js';

// A real browser, and one test restarts the server under it.
setDefaultTimeout(20_000);
registerHarness();

describe('asks', () => {
	useFreshServer('test');

	it('a plan approved from the card is the pane’s action, through the API; the card follows the event', async () => {
		const { context, page } = await open(`/chat/session/${API}`);
		const sheet = page.getByRole('region', { name: 'plan' });

		await sheet.waitFor({ timeout: 5000 });
		await sheet.getByRole('button', { name: 'Approve · auto mode', exact: true }).click();
		await waitUntil(() => h.server.effects.includes('resolve_ask'));
		expect(
			h.os.received.some(
				(message) => message.type === 'run_action' && message.actionId === 'approve_plan',
			),
		).toBe(true);
		h.server.store.dispatch({ type: 'ask_closed', askId: 'ask-plan' });
		await sheet.waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	});

	it('Deny clicked with no reason → denied once, never asked for words', async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`);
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
		expect(h.os.received.filter((message) => message.type === 'run_action')).toHaveLength(1);
		expect(await page.locator('.os-turn', { hasText: 'What should it say?' }).count()).toBe(0);
		await context.close();
	});

	// What the page sent for an ask, in order.
	const answersFrom = (page: Page): { ask: string; body: unknown }[] => {
		const answers: { ask: string; body: unknown }[] = [];

		page.on('request', (request) => {
			const ask = request.url().match(/\/asks\/([^/]+)\/answer$/)?.[1];

			if (ask) {
				answers.push({ ask, body: request.postDataJSON() });
			}
		});

		return answers;
	};

	const openPermission = (id: string, command: string) =>
		h.server.store.dispatch({
			type: 'ask_opened',
			ask: {
				id,
				ref: FRONT,
				at: Date.now(),
				kind: 'permission',
				toolName: 'Bash',
				summary: `run ${command}`,
				input: { command },
				suggestions: [
					{
						type: 'addRules',
						behavior: 'allow',
						destination: 'localSettings',
						rules: [{ toolName: 'Bash', ruleContent: `${command}:*` }],
					},
				],
			},
		});

	it('Always allow remembers; Deny and say why sends the reason, and Esc backs out of it', async () => {
		const { context, page } = await open(`/chat/session/${FRONT}`);
		const answers = answersFrom(page);
		const sheet = page.getByRole('region', { name: 'permission' });

		await sheet.getByRole('button', { name: /^Always allow/ }).click();
		await waitUntil(() => answers.length === 1);
		expect(answers[0]).toEqual({
			ask: 'ask-perm',
			body: { kind: 'permission', decision: 'always' },
		});

		openPermission('ask-why', 'git push');
		await sheet.locator('.sh-cmd', { hasText: 'git push' }).waitFor({ timeout: 5000 });
		const why = sheet.getByRole('button', { name: 'Deny and say why…' });
		const field = sheet.getByLabel('What should it do instead?');

		await why.click();
		await field.press('Enter');
		await field.press('Escape');
		await why.waitFor({ timeout: 5000 });
		expect(answers).toHaveLength(1);

		await why.click();
		await field.fill('use the staging remote');
		await field.press('Enter');
		await waitUntil(() => answers.length === 2);
		expect(answers[1]).toEqual({
			ask: 'ask-why',
			body: { kind: 'permission', decision: 'deny', message: 'use the staging remote' },
		});
		await context.close();
	});

	it('a field left open on one ask → closed on the next', async () => {
		openPermission('ask-next', 'git status');
		const { context, page } = await open(`/chat/session/${FRONT}`);
		const sheet = page.getByRole('region', { name: 'permission' });

		await sheet.getByRole('button', { name: 'Deny and say why…' }).click();
		await sheet.getByLabel('What should it do instead?').fill('half a thought');
		h.server.store.dispatch({ type: 'ask_closed', askId: 'ask-perm' });
		await sheet.locator('.sh-cmd', { hasText: 'git status' }).waitFor({ timeout: 5000 });
		expect(await sheet.getByLabel('What should it do instead?').count()).toBe(0);
		await context.close();
	});

	it('several picks → sent in the order listed, whatever order they were picked in', async () => {
		h.server.store.dispatch({ type: 'ask_closed', askId: 'ask-perm' });
		h.server.store.dispatch({
			type: 'ask_opened',
			ask: {
				id: 'ask-many',
				ref: FRONT,
				at: Date.now(),
				kind: 'question',
				input: {},
				questions: [
					{
						question: 'Which suites?',
						multiSelect: true,
						options: [{ label: 'unit' }, { label: 'e2e' }, { label: 'lint' }],
					},
				],
			},
		});
		const { context, page } = await open(`/chat/session/${FRONT}`);
		const answers = answersFrom(page);
		const sheet = page.getByRole('region', { name: 'question' });
		const send = sheet.getByRole('button', { name: 'Send', exact: true });

		await send.waitFor({ timeout: 5000 });
		expect(await send.isDisabled()).toBe(true);
		await sheet.getByRole('button', { name: /lint/ }).click();
		await sheet.getByRole('button', { name: /unit/ }).click();
		await send.click();
		await waitUntil(() => answers.length === 1);
		expect(answers[0]).toEqual({
			ask: 'ask-many',
			body: { kind: 'question', answers: { 'Which suites?': 'unit, lint' } },
		});
		await context.close();
	});

	it('Switch now and After this → each sends its own answer', async () => {
		const { context, page } = await open(`/chat/session/${SIGNALS}`);
		const answers = answersFrom(page);
		const sheet = page.getByRole('region', { name: 'switch' });
		const redirect = (id: string) =>
			h.server.store.dispatch({
				type: 'ask_opened',
				ask: {
					id,
					ref: SIGNALS,
					at: Date.now(),
					kind: 'redirect',
					text: 'check the totals on mobile',
					target: null,
				},
			});

		redirect('ask-after');
		await sheet.getByRole('button', { name: 'After this', exact: true }).click();
		await waitUntil(() => answers.length === 1);
		await sheet.waitFor({ state: 'detached', timeout: 5000 });
		redirect('ask-now');
		await sheet.getByRole('button', { name: 'Switch now', exact: true }).click();
		await waitUntil(() => answers.length === 2);
		expect(answers).toEqual([
			{ ask: 'ask-after', body: { kind: 'redirect', isApproved: false } },
			{ ask: 'ask-now', body: { kind: 'redirect', isApproved: true } },
		]);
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

		const { context, page } = await open(`/chat/session/${API}`);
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
		await page
			.getByRole('status')
			.filter({ hasText: 'already answered' })
			.waitFor({ timeout: 5000 });
		await confirm.waitFor({ state: 'detached', timeout: 5000 });
		await context.close();
	});

	it('words sent from the box go straight to the session, never through the tab session', async () => {
		const { context, page } = await open(`/chat/session/${SIGNALS}`);
		const box = page.getByRole('textbox', { name: /Message to/ });

		await box.fill('and the DST switch too');
		await box.press('Enter');
		await waitUntil(() =>
			sessionOf(SIGNALS).queue.some((queued) => queued.text === 'and the DST switch too'),
		);
		await page.waitForFunction(() => document.querySelector('textarea')?.value === '');
		expect(h.os.said()).toEqual([]);
		await context.close();
	});

	it('a file alone, sent while it still uploads → it goes once it is in', async () => {
		const { context, page } = await open(`/chat/session/${SIGNALS}`);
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
		const { context, page } = await open(`/chat/session/${SIGNALS}`);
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
		const { context, page } = await open(`/chat/session/${SIGNALS}`);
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
		// The pane offers the new call's answers once its report reaches crew's server; a click
		// before that is refused there as out of date.
		await waitUntil(() =>
			h.os.received.some(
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
		const { context, page } = await open(`/chat/session/${SIGNALS}`);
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
		const { context, page } = await open(`/chat/session/${API}%231`);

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
		const { context, page } = await open(`/chat/session/${API}%231`);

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
