// A phone's notifications in a real browser, its worker the real one: only the permission and the
// browser's push service are made up, since a browser under test has neither.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { BrowserContext, Page } from 'playwright';
import { fakePhone } from '../../src/push/test-support.js';
import { permissionAsk } from '../support/reduce.js';
import { PAGE_PHONE_KEY } from './page-server.js';
import { SIGNALS } from './os-seed.js';
import {
	bigCard,
	h,
	open,
	registerHarness,
	sideCard,
	useFreshServer,
	waitForTitle,
	waitUntil,
	watchPageErrors,
} from './voice-os-harness.js';

setDefaultTimeout(30_000);
registerHarness();

const IPHONE =
	'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const HOME = 'things need you';

interface PhoneOptions {
	isInstalled?: boolean;
	permission?: NotificationPermission;
	// What the person answers when asked.
	answer?: NotificationPermission;
	isSecure?: boolean;
	hasPush?: boolean;
}

const shoot = async (page: Page, name: string) => {
	if (process.env.SHOTS) {
		await page.waitForTimeout(400);
		await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
	}
};

const openPhone = async (
	path: string,
	{
		isInstalled = true,
		permission = 'default',
		answer = 'granted',
		isSecure = true,
		hasPush = true,
	}: PhoneOptions = {},
) => {
	const phone = fakePhone('https://web.push.apple.com/p1');
	const context = await h.browser.newContext({
		viewport: { width: 390, height: 844 },
		hasTouch: true,
		userAgent: IPHONE,
		reducedMotion: 'reduce',
	});

	await context.addInitScript(
		({ target, ...options }) => {
			localStorage.setItem('voiceos.os.voice', 'off');
			const define = (on: object, name: string, get: () => unknown) =>
				Object.defineProperty(on, name, { get, configurable: true });
			const { endpoint, ...keys } = target;
			const subscription = {
				options: { applicationServerKey: null },
				toJSON: () => ({ endpoint, keys }),
				unsubscribe: async () => {
					localStorage.removeItem('test.subscribed');

					return true;
				},
			};

			// As the phone's own settings would keep it, across pages.
			localStorage.setItem(
				'test.permission',
				localStorage.getItem('test.permission') ?? options.permission,
			);
			define(navigator, 'standalone', () => options.isInstalled);
			define(Notification, 'permission', () => localStorage.getItem('test.permission'));

			Notification.requestPermission = async () => {
				localStorage.setItem('test.permission', options.answer);

				return options.answer;
			};

			if (!options.isSecure) {
				define(window, 'isSecureContext', () => false);
			}

			if (!options.hasPush) {
				Reflect.deleteProperty(window, 'PushManager');

				return;
			}

			PushManager.prototype.getSubscription = async () =>
				localStorage.getItem('test.subscribed') ? (subscription as never) : null;

			PushManager.prototype.subscribe = async (given) => {
				localStorage.setItem('test.subscribed', String(given?.applicationServerKey));

				return subscription as never;
			};
		},
		{ target: phone.target, isInstalled, permission, answer, isSecure, hasPush },
	);
	context.setDefaultTimeout(8000);
	const page = await context.newPage();

	watchPageErrors(page);
	await page.goto(h.server.url(`/phone/${PAGE_PHONE_KEY}`));

	if (isInstalled) {
		await waitForTitle(page, HOME);
	} else {
		await page.getByRole('button', { name: 'Keep using it in Safari' }).click();
	}

	if (path !== '/chat') {
		await page.goto(h.server.url(path));
	}

	return { context, page, phone };
};

const openSettings = async (options: PhoneOptions = {}) => {
	const opened = await openPhone('/chat/settings', options);

	await waitForTitle(opened.page, 'Settings');
	await bigCard(opened.page).locator('[data-ref="phone"]').getByRole('button').first().click();
	const item = opened.page.locator('[data-notifications]');

	await item.waitFor();

	return { ...opened, item };
};

const stateIs = (page: Page, state: string) =>
	page.locator(`[data-notifications="${state}"]`).waitFor();

describe('Settings on the phone', () => {
	useFreshServer('test');

	it('turned on → its worker runs, a test reaches it, its choice is kept; turned off → nothing left', async () => {
		const { context, page, phone, item } = await openSettings();

		await stateIs(page, 'off');
		await shoot(page, 'Notifications-off');
		await item.getByRole('button', { name: 'Turn on' }).click();
		await stateIs(page, 'on');
		expect(
			await page.evaluate(async () => (await navigator.serviceWorker.ready).active?.scriptURL),
		).toBe(h.server.url('/push-worker.js'));

		await item.getByRole('button', { name: 'Send a test' }).click();
		await item.getByRole('status').waitFor();
		await shoot(page, 'Notifications-on');
		expect(h.server.pushService.sent).toHaveLength(1);
		expect(await phone.read(h.server.pushService.sent[0]!.body)).toContain('"web_push":8030');

		await item.getByRole('checkbox').click();
		await page.reload();
		await stateIs(page, 'on');
		expect(await item.getByRole('checkbox').isChecked()).toBe(true);

		await item.getByRole('button', { name: 'Turn off' }).click();
		await stateIs(page, 'off');
		expect(await page.evaluate(() => localStorage.getItem('test.subscribed'))).toBeNull();
		await context.close();
	});

	it('a test that does not get through → said', async () => {
		const { context, page, item } = await openSettings();

		await item.getByRole('button', { name: 'Turn on' }).click();
		await stateIs(page, 'on');
		h.server.pushService.answers.push(500);
		await item.getByRole('button', { name: 'Send a test' }).click();
		await item.getByText("The test didn't get through.").waitFor();
		await context.close();
	});

	it('refused when asked → how to allow it, no button that cannot work', async () => {
		const { context, page, item } = await openSettings({ answer: 'denied' });

		await item.getByRole('button', { name: 'Turn on' }).click();
		await stateIs(page, 'blocked');
		await item.getByText('Notifications are blocked for crew.').waitFor();
		await shoot(page, 'Notifications-blocked');
		expect(await item.getByRole('button').count()).toBe(0);

		// Allowed in the phone's settings, then back in crew.
		await page.evaluate(() => {
			localStorage.setItem('test.permission', 'granted');
			document.dispatchEvent(new Event('visibilitychange'));
		});
		await stateIs(page, 'off');
		await context.close();
	});

	it('the question waved away → may be asked again', async () => {
		const { context, page, item } = await openSettings({ answer: 'default' });

		await item.getByRole('button', { name: 'Turn on' }).click();
		await item.getByText('Not turned on.').waitFor();
		await stateIs(page, 'off');
		await context.close();
	});

	it.each<[string, PhoneOptions, string]>([
		['insecure', { isSecure: false }, 'need a secure connection'],
		['needs_install', { isInstalled: false }, 'Save crew to your home screen first'],
		['unsupported', { hasPush: false }, 'needs iOS 16.4 or later'],
	])('%s → why, and no button', async (state, options, words) => {
		const { context, page, item } = await openSettings(options);

		await stateIs(page, state);
		await item.getByText(words).waitFor();
		expect(await item.getByRole('button').count()).toBe(0);
		await context.close();
	});
});

const HINT = 'Want to know when a session needs you?';

const isHintGone = async (context: BrowserContext, page: Page) => {
	await waitForTitle(page, HOME);
	await page.waitForTimeout(500);
	expect(await page.getByText(HINT).count()).toBe(0);
	await context.close();
};

describe('Home on the phone', () => {
	useFreshServer('test');

	it('offers them once: turned on there → gone, and the computer says which phone has them', async () => {
		const listed = h.server.crew.machines.local?.phones[0];

		if (listed) {
			listed.id = 'p1';
		}

		const { context, page } = await openPhone('/chat');

		await page.getByText(HINT).waitFor();
		await shoot(page, 'Notifications-home');
		await page.getByRole('button', { name: 'Turn on notifications' }).click();
		await page.getByText(HINT).waitFor({ state: 'detached' });

		const computer = await open('/chat/settings', undefined, h.server, (tab) =>
			tab.evaluate(() => localStorage.setItem('voiceos.os.voice', 'off')),
		);

		await waitForTitle(computer.page, 'Settings');
		await bigCard(computer.page).locator('[data-ref="phone"]').getByRole('button').first().click();
		await sideCard(computer.page, 'Phone and tablet').getByText('notifications on').waitFor();
		await shoot(computer.page, 'Notifications-computer');
		await computer.context.close();
		await context.close();
	});

	it('waved away → stays away', async () => {
		const { context, page } = await openPhone('/chat');

		await page.getByText(HINT).waitFor();
		await page.locator('.os-hint-line', { hasText: HINT }).getByLabel('Dismiss').click();
		await page.reload();
		await isHintGone(context, page);
	});

	it.each<[string, PhoneOptions]>([
		['in Safari', { isInstalled: false }],
		['blocked', { permission: 'denied' }],
	])('%s → offers nothing it cannot do', async (_name, options) => {
		const { context, page } = await openPhone('/chat', options);

		await isHintGone(context, page);
	});
});

describe('a session asks while the phone is locked', () => {
	useFreshServer('test');

	it('→ a notification; tapped, it opens on that session; on crew’s screen → none', async () => {
		const { context, page, phone } = await openPhone('/chat');
		const { sent } = h.server.pushService;

		await page.getByRole('button', { name: 'Turn on notifications' }).click();
		await page.getByText(HINT).waitFor({ state: 'detached' });

		// Longer than what is waited for a phone that is locked.
		h.server.store.dispatch({ type: 'ask_opened', ask: permissionAsk('seen', SIGNALS) });
		await page.waitForTimeout(8000);
		expect(sent).toHaveLength(0);
		h.server.store.dispatch({ type: 'ask_closed', askId: 'seen' });

		await page.close();
		await waitUntil(() => h.os.os.lastOnScreen() === null);
		h.server.store.dispatch({ type: 'ask_opened', ask: permissionAsk('locked', SIGNALS) });
		await waitUntil(() => sent.length === 1, 10_000);

		const { notification } = JSON.parse(await phone.read(sent[0]!.body));
		const tapped = await context.newPage();

		watchPageErrors(tapped);
		await tapped.goto(notification.navigate);
		await waitForTitle(tapped, 'signals');
		await context.close();
	});

	it('several at once → Home, whatever was open before', async () => {
		const { context, page } = await openPhone(`/chat/session/${SIGNALS}`);

		await waitForTitle(page, 'signals');
		await page.goto(h.server.url('/chat/home'));
		await waitForTitle(page, HOME);
		await context.close();
	});
});
