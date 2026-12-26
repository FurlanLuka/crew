// The settings that run crew, in a real browser: machines, updates, backups, addresses, disk and
// uninstall, each its exact command and nothing before its confirm.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { Page } from 'playwright';
import type { SetupCommand } from '../../src/crew/commands.js';
import { PAGE_PHONE_KEY } from './page-server.js';
import {
	bigCard,
	h,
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

const machineOf = (type: SetupCommand['type']): string | undefined =>
	h.server.crew.calls.find((call) => call.command.type === type)?.machine;

const showSection = async (page: Page, id: string, title: string) => {
	await waitForTitle(page, 'Settings');
	await bigCard(page).locator(`[data-ref="${id}"]`).getByRole('button', { name: 'Open' }).click();
	const card = sideCard(page, title);

	await card.waitFor();

	return card;
};

const openSection = async (id: string, title: string) => {
	const { context, page } = await openQuiet('/chat/settings');

	return { context, page, card: await showSection(page, id, title) };
};

const fakeMac = () => {
	const { local } = h.server.crew.machines;

	if (!local) {
		throw new Error('no local machine in the fake crew');
	}

	return local;
};

describe('the settings list', () => {
	useFreshServer('test');

	it('a release is out → its row says so; the gear stays lit on its pages and opens it again', async () => {
		h.server.crew.setAnswer('update_check', { current: '8.1.0', latest: '9.0.0', available: true });
		const { context, page } = await openQuiet('/chat/settings');
		const gear = page.getByRole('button', { name: 'Settings', exact: true });

		await waitForTitle(page, 'Settings');
		await bigCard(page).locator('[data-ref="updates"]').getByText('9.0.0 is out').waitFor();
		await bigCard(page).locator('[data-ref="repos"]').getByRole('button', { name: 'Open' }).click();
		await waitForTitle(page, 'Repos');
		expect(await gear.getAttribute('aria-current')).toBe('page');
		await gear.click();
		await waitForTitle(page, 'Settings');
		await context.close();
	});

	it('Update pressed → the row stops saying it is out; opened again, not asked again', async () => {
		h.server.crew.setAnswer('update_check', { current: '8.1.0', latest: '9.0.0', available: true });
		const { context, page, card } = await openSection('updates', 'Updates');
		const updates = bigCard(page).locator('[data-ref="updates"]');

		const update = card.getByRole('button', { name: 'Update', exact: true });

		await updates.getByText('9.0.0 is out').waitFor();
		// The card asks for itself: its own answer is in before the next one changes.
		await update.waitFor();
		h.server.crew.setAnswer('update_check', {
			current: '9.0.0',
			latest: '9.0.0',
			available: false,
		});
		const reread = page.waitForResponse(
			(response) =>
				response.url().endsWith('/api/crew') &&
				(response.request().postData() ?? '').includes('update_check'),
		);

		await update.click();
		await updates.getByText('9.0.0 is out').waitFor({ state: 'detached' });
		await card.getByRole('button', { name: "Restart crew's server" }).waitFor();
		await (await reread).finished();
		await page.waitForTimeout(100);
		const asked = commandsOf('update_check').length;

		await bigCard(page).locator('[data-ref="repos"]').getByRole('button', { name: 'Open' }).click();
		await waitForTitle(page, 'Repos');
		await page.getByRole('button', { name: 'Settings', exact: true }).click();
		await waitForTitle(page, 'Settings');
		await page.waitForTimeout(300);
		expect(commandsOf('update_check')).toHaveLength(asked);
		await context.close();
	});
});

describe('Machines', () => {
	useFreshServer('test');

	it('one added by its address; one out of reach removed after its confirm', async () => {
		const { context, page, card } = await openSection('machines', 'Machines');

		await card.getByRole('button', { name: 'Add a machine' }).click();
		await card.getByLabel('SSH address').fill('dev@lab-mini');
		await card.getByLabel('Name').fill('Lab');
		await card.getByRole('button', { name: 'Connect' }).click();
		await waitUntil(() => commandsOf('machines_add').length === 1);
		expect(commandsOf('machines_add')).toEqual([
			{ type: 'machines_add', host: 'dev@lab-mini', name: 'Lab' },
		]);

		await card.getByRole('button', { name: 'Remove build-box' }).click();
		const confirm = page.getByRole('dialog', { name: 'Remove build-box?' });

		await confirm.getByText('Nothing on the machine is deleted').waitFor();
		expect(commandsOf('machines_rm')).toEqual([]);
		await confirm.getByRole('button', { name: 'Remove machine' }).click();
		await waitUntil(() => commandsOf('machines_rm').length === 1);
		expect(commandsOf('machines_rm')).toEqual([{ type: 'machines_rm', id: 'vm2', confirm: true }]);
		expect(h.server.crew.calls.find((call) => call.command.type === 'machines_rm')?.machine).toBe(
			'local',
		);
		await context.close();
	});
});

describe('Updates and backups', () => {
	useFreshServer('test');

	it("a new release → Update → Restart crew's server", async () => {
		const { context, card } = await openSection('updates', 'Updates');

		await card.getByText('crew 4.2.0 is out').waitFor();
		await card.getByRole('button', { name: 'Update', exact: true }).click();
		await card.getByText('crew 4.2.0 is installed').waitFor();
		await card.getByRole('button', { name: "Restart crew's server" }).click();
		await waitUntil(() => commandsOf('server_restart').length === 1);
		expect(commandsOf('update')).toEqual([{ type: 'update' }]);
		await context.close();
	});

	it('updated and restarted elsewhere under an open card → read again, never “Could not check”', async () => {
		h.server.crew.setAnswer('update_check', { current: '8.1.0', latest: '9.0.0', available: true });
		const { context, page, card } = await openSection('updates', 'Updates');

		await card.getByText('crew 9.0.0 is out').waitFor();
		h.server.crew.setAnswer('update_check', {
			current: '9.0.0',
			latest: '9.0.0',
			available: false,
			line: 'crew 9.0.0 is the latest',
		});
		await page.route('**/api/v1/os', async (route) => {
			const response = await route.fetch();

			await route.fulfill({ response, json: { ...(await response.json()), version: '9.0.0' } });
		});
		await page.evaluate(() => window.dispatchEvent(new Event('focus')));
		await card.getByText('crew 9.0.0 is the latest').waitFor({ timeout: 5000 });
		await context.close();
	});

	it('one taken now; a restore said whole before it runs', async () => {
		const { context, page, card } = await openSection('backups', 'Backups');
		const rows = card.locator('[data-backup]');

		await rows.first().waitFor();
		expect(await rows.count()).toBe(2);
		await card.getByRole('button', { name: 'Back up now' }).click();
		await rows.nth(2).waitFor();

		await card
			.locator('[data-backup="20261201-093000-7.0.6"]')
			.getByRole('button', { name: 'Restore…' })
			.click();
		const confirm = page.getByRole('dialog', { name: 'Restore 20261201-093000-7.0.6?' });

		await confirm.getByText('workstreams made since, removed: store-front/latency').waitFor();
		expect(await confirm.innerText()).toContain('then reconnects on the old version');
		expect(commandsOf('restore')).toEqual([]);
		await confirm.getByRole('button', { name: 'Restore', exact: true }).click();
		await card.getByText("crew's server is stopping now").waitFor();
		expect(commandsOf('restore')).toEqual([
			{ type: 'restore', backup: '20261201-093000-7.0.6', confirm: true },
		]);
		await context.close();
	});

	it('on a phone’s own key: neither a restore nor an uninstall is offered', async () => {
		const context = await h.browser.newContext({ viewport: { width: 390, height: 844 } });

		context.setDefaultTimeout(8000);
		const page = await context.newPage();

		watchPageErrors(page);
		await page.goto(h.server.url(`/phone/${PAGE_PHONE_KEY}`));
		await page.goto(h.server.url('/chat/settings'));
		await waitForTitle(page, 'Settings');
		await bigCard(page).locator('[data-ref="backups"] .os-row-press').click();
		await page.getByText('Restoring one is done from the Mac').waitFor();
		expect(await page.getByRole('button', { name: 'Restore…' }).count()).toBe(0);
		await page.getByRole('button', { name: 'Close Backups' }).last().click();
		await bigCard(page).locator('[data-ref="uninstall"] .os-row-press').click();
		await page.getByText('Uninstalling is done from the Mac').waitFor();
		expect(await page.getByRole('button', { name: /Uninstall crew…/ }).count()).toBe(0);
		await context.close();
	});
});

describe('Addresses, disk and uninstall', () => {
	useFreshServer('test');

	it('only what changed is set; Trust says what the other device opens', async () => {
		const { context, page, card } = await openSection('network', 'Addresses and proxy');
		const ip = card.getByRole('textbox', { name: 'Server IP' });

		await page.waitForFunction(
			() =>
				(document.querySelector('.os-side input') as HTMLInputElement | null)?.value ===
				'192.168.1.20',
		);
		// A port at its default reads empty, the placeholder says which.
		const https = card.getByRole('textbox', { name: 'HTTPS port' });

		expect(await https.count()).toBe(0);
		await card.getByText('Ports', { exact: true }).click();
		expect(await https.inputValue()).toBe('');
		expect(await https.getAttribute('placeholder')).toBe('443 (default)');
		await ip.fill('10.0.0.9');
		await card.getByRole('button', { name: 'Save' }).click();
		await waitUntil(() => commandsOf('config_set').length === 1);
		expect(commandsOf('config_set')).toEqual([
			{ type: 'config_set', key: 'server_ip', value: '10.0.0.9' },
		]);

		await card.getByRole('button', { name: 'Trust on other devices' }).click();
		await card.getByText('open http://192.168.1.20/crew-ca.pem').waitFor();
		await context.close();
	});

	it('a port of its own → the ports shown at once', async () => {
		h.server.crew.setAnswer('config_show', { server_ip: '192.168.1.20', proxy_port: 8080 });
		const { context, card } = await openSection('network', 'Addresses and proxy');
		const http = card.getByRole('textbox', { name: 'HTTP port' });

		await http.waitFor();
		expect(await http.inputValue()).toBe('8080');
		await context.close();
	});

	it('another machine picked → read and saved there', async () => {
		const { context, card } = await openSection('network', 'Addresses and proxy');

		await card.getByRole('combobox', { name: 'Machine' }).selectOption('vm1');
		await waitUntil(() =>
			h.server.crew.calls.some(
				(call) => call.machine === 'vm1' && call.command.type === 'config_show',
			),
		);
		await card.getByRole('textbox', { name: 'Server IP' }).fill('10.0.0.9');
		await card.getByRole('button', { name: 'Save' }).click();
		await waitUntil(() => commandsOf('config_set').length === 1);
		expect(machineOf('config_set')).toBe('vm1');
		await context.close();
	});

	// crew clean lists one prune row per repo whether or not git has anything to prune, so those rows
	// never make Left behind say there is something to clear.
	it('Left behind counts and lists what goes, never git’s prune rows', async () => {
		fakeMac().cleanDryRun = [
			{ kind: 'prune', path: '/Users/dev/.crew/projects/store-api', removed: false },
			{ kind: 'check', path: '/Users/dev/.crew/checks/store-api.json', removed: false },
		];
		const { context, page, card } = await openSection('disk', 'Disk');

		await card.getByText('1 thing', { exact: true }).waitFor();
		await card.getByRole('button', { name: 'Clean up…' }).click();
		const confirm = page.getByRole('dialog', { name: "Clean up what's left behind?" });

		await confirm.locator('ul.cost li').first().waitFor();
		expect(await confirm.locator('ul.cost li').allInnerTexts()).toEqual([
			'an old check: /Users/dev/.crew/checks/store-api.json',
		]);
		expect(commandsOf('clean')).toEqual([]);
		await confirm.getByRole('button', { name: 'Clean up' }).click();
		await waitUntil(() => commandsOf('clean').length === 1);
		expect(commandsOf('clean')).toEqual([{ type: 'clean', confirm: true }]);
		expect(machineOf('clean')).toBe('local');
		await context.close();
	});

	it('another machine picked → its trash is emptied and its leftovers cleared, never this Mac’s', async () => {
		const { vm1 } = h.server.crew.machines;

		if (vm1) {
			vm1.cleanDryRun = [
				{ kind: 'check', path: '/home/dev/.crew/checks/signals.json', removed: false },
			];
		}

		const { context, page, card } = await openSection('disk', 'Disk');

		await card.getByRole('combobox', { name: 'Machine' }).selectOption('vm1');
		await card.getByText('1 thing', { exact: true }).waitFor();
		await card.getByRole('button', { name: 'Clean up…' }).click();
		await page
			.getByRole('dialog', { name: "Clean up what's left behind?" })
			.getByRole('button', { name: 'Clean up' })
			.click();
		await waitUntil(() => commandsOf('clean').length === 1);
		await card.getByRole('button', { name: 'Empty now…' }).click();
		await page
			.getByRole('dialog', { name: 'Empty the trash?' })
			.getByRole('button', { name: 'Empty the trash' })
			.click();
		await waitUntil(() => commandsOf('trash_empty').length === 1);
		expect([machineOf('clean'), machineOf('trash_empty')]).toEqual(['vm1', 'vm1']);
		await context.close();
	});

	it('only prune rows → nothing to clear, Clean up is off', async () => {
		fakeMac().cleanDryRun = [
			{ kind: 'prune', path: '/Users/dev/code/store-front', removed: false },
		];
		const { context, card } = await openSection('disk', 'Disk');

		await card.getByText('Nothing', { exact: true }).waitFor();
		expect(await card.getByRole('button', { name: 'Clean up…' }).isDisabled()).toBe(true);
		await context.close();
	});

	it('the trash emptied only after its confirm', async () => {
		const { context, page, card } = await openSection('disk', 'Disk');

		await card.getByRole('button', { name: 'Empty now…' }).click();
		const confirm = page.getByRole('dialog', { name: 'Empty the trash?' });

		await confirm.waitFor();
		expect(commandsOf('trash_empty')).toEqual([]);
		await confirm.getByRole('button', { name: 'Empty the trash' }).click();
		await waitUntil(() => commandsOf('trash_empty').length === 1);
		await context.close();
	});

	it('uninstall that keeps the records → said so to crew', async () => {
		const { context, page, card } = await openSection('uninstall', 'Uninstall crew');

		await card.getByRole('button', { name: 'Uninstall crew…' }).click();
		const confirm = page.getByRole('dialog');

		await confirm.getByLabel('Type uninstall to confirm').fill('uninstall');
		await confirm.locator('.btn.danger').click();
		await waitUntil(() => commandsOf('uninstall').length === 1);
		expect(commandsOf('uninstall')).toEqual([{ type: 'uninstall', mode: 'keep', confirm: true }]);
		await context.close();
	});

	it('uninstall needs the word typed', async () => {
		const { context, page, card } = await openSection('uninstall', 'Uninstall crew');

		await card.getByRole('button', { name: 'Uninstall and delete everything…' }).click();
		const confirm = page.getByRole('dialog', { name: 'Uninstall crew and delete ~/.crew?' });
		const go = confirm.getByRole('button', { name: 'Uninstall and delete' });

		expect(await go.isDisabled()).toBe(true);
		await confirm.getByLabel('Type uninstall to confirm').fill('uninstall');
		await go.click();
		await card.getByText('crew is uninstalled').waitFor();
		expect(commandsOf('uninstall')).toEqual([{ type: 'uninstall', mode: 'purge', confirm: true }]);
		await context.close();
	});
});
