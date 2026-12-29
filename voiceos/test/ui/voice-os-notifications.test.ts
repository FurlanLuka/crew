// A phone's notifications in a real browser, its worker registered for real: the permission and the
// browser's push service are made up, since a browser under test has neither. What the worker does with
// a push and a tap is push-worker.spec.ts's.
import { describe, expect, it, setDefaultTimeout } from 'bun:test';
import type { BrowserContext, Page } from 'playwright';
import { fakePhone } from '../../src/push/test-support.js';
import { chatSessionPath } from '../../src/shared/chat-path.js';
import { permissionAsk } from '../support/reduce.js';
import { PAGE_PHONE_KEY, PAGE_TOKEN } from './page-server.js';
import { FRONT, SIGNALS } from './os-seed.js';
import {
	bigCard,
	h,
	open,
	openQuiet,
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
const PHONE = { width: 390, height: 844 };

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
				options: {
					// The key it was made with, as a browser gives it back.
					get applicationServerKey() {
						const text = atob(
							(localStorage.getItem('test.subscribed') ?? '')
								.replaceAll('-', '+')
								.replaceAll('_', '/'),
						);

						return Uint8Array.from(text, (each) => each.charCodeAt(0)).buffer;
					},
				},
				toJSON: () => ({ endpoint, keys }),
				unsubscribe: async () => {
					if (localStorage.getItem('test.isStuck')) {
						throw new DOMException('no', 'NetworkError');
					}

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
				localStorage.setItem('test.isAsked', '1');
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
				// What a phone's browser refuses.
				if (!given?.userVisibleOnly) {
					throw new DOMException('no', 'NotAllowedError');
				}

				const kept = localStorage.getItem('test.subscribed');

				if (kept === String(given.applicationServerKey)) {
					return subscription as never;
				}

				if (kept) {
					throw new DOMException('no', 'InvalidStateError');
				}

				if (localStorage.getItem('test.isOffline')) {
					throw new DOMException('no', 'AbortError');
				}

				if (localStorage.getItem('test.isSilent')) {
					dispatchEvent(new Event('test.silent'));
					await new Promise((answer) => addEventListener('test.answer', answer, { once: true }));
				}

				localStorage.setItem('test.subscribed', String(given.applicationServerKey));
				localStorage.setItem('test.made', String(Number(localStorage.getItem('test.made')) + 1));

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

const fetchPush = async () =>
	(await (
		await fetch(h.server.url('/api/v1/push'), {
			headers: { authorization: `Bearer ${PAGE_TOKEN}` },
		})
	).json()) as { publicKey: string; phones: string[] };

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
		expect(await page.evaluate(() => localStorage.getItem('test.subscribed'))).toBe(
			(await fetchPush()).publicKey,
		);

		await item.getByRole('button', { name: 'Send a test' }).click();
		await item.getByRole('status').waitFor();
		await shoot(page, 'Notifications-on');
		expect(h.server.pushService.sent).toHaveLength(1);
		expect(await phone.read(h.server.pushService.sent[0]!.body)).toContain('"web_push":8030');

		const saved = page.waitForResponse((reply) => reply.url().endsWith('/push/settings'));

		await item.getByRole('checkbox').click();
		await saved;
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
		await item.getByText('It may be busy, or the computer offline').waitFor();

		// Read again on coming back, which says nothing of the test.
		await Promise.all([
			page.waitForResponse((reply) => reply.url().endsWith('/api/v1/push')),
			page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))),
		]);
		await page.waitForTimeout(300);
		expect(await item.getByText('It may be busy, or the computer offline').count()).toBe(1);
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

	it('asked within the tap itself, as an iPhone wants; waved away → may be asked again', async () => {
		const { context, page, item } = await openSettings({ answer: 'default' });
		const isAsked = await item.getByRole('button', { name: 'Turn on' }).evaluate((button) => {
			(button as HTMLButtonElement).click();

			return localStorage.getItem('test.isAsked');
		});

		expect(isAsked).toBe('1');
		await item.getByText('Not turned on.').waitFor();
		await stateIs(page, 'off');
		await context.close();
	});

	it('an address past a certificate warning, where no worker may run → the certificate, not the network', async () => {
		const { context, page, item } = await openSettings();

		await page.evaluate(() => {
			ServiceWorkerContainer.prototype.register = async () => {
				throw new DOMException('An SSL certificate error occurred', 'SecurityError');
			};
		});
		await item.getByRole('button', { name: 'Turn on' }).click();
		await item.getByText("doesn't trust crew's certificate yet").waitFor();
		await context.close();
	});

	it.each<[string, PhoneOptions, string]>([
		['insecure', { isSecure: false }, 'need a secure (https) address'],
		['needs_install', { isInstalled: false }, 'saved to the home screen'],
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

	it('offers them: turned on there → said, and the computer says which phone has them', async () => {
		const listed = h.server.crew.machines.local?.phones[0];

		if (listed) {
			listed.id = 'p1';
		}

		const { context, page } = await openPhone('/chat');

		await page.getByText(HINT).waitFor();
		await shoot(page, 'Notifications-home');
		await page.getByRole('button', { name: 'Turn on notifications' }).click();
		await page.getByText('Notifications are on.').waitFor();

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
		// Once crew has said where they stand, the line would be there.
		await Promise.all([
			page.waitForResponse((reply) => reply.url().endsWith('/api/v1/push')),
			page.reload(),
		]);
		await isHintGone(context, page);
	});

	it.each<[string, PhoneOptions]>([
		['in Safari', { isInstalled: false }],
		['blocked', { permission: 'denied' }],
	])('%s → offers nothing it cannot do', async (_name, options) => {
		const { context, page } = await openPhone('/chat', options);

		// What the line waits for, if it asks at all.
		await page.reload({ waitUntil: 'networkidle' });
		await isHintGone(context, page);
	});
});

describe('a session asks', () => {
	useFreshServer('test');

	const ask = (id: string) =>
		h.server.store.dispatch({ type: 'ask_opened', ask: permissionAsk(id, SIGNALS) });
	const isOnScreen = () => h.os.os.lastOnScreen('p1') !== null;
	const look = (page: Page, state: 'hidden' | 'visible') =>
		page.evaluate((to) => {
			Object.defineProperty(document, 'visibilityState', { value: to, configurable: true });
			document.dispatchEvent(new Event('visibilitychange'));
		}, state);

	const turnOnAtHome = async () => {
		const opened = await openPhone('/chat');

		await opened.page.getByRole('button', { name: 'Turn on notifications' }).click();
		await opened.page.getByText('Notifications are on.').waitFor();

		return opened;
	};

	it('crew on the phone’s screen → none; the phone locked with crew open → rings', async () => {
		const { context, page } = await turnOnAtHome();
		const { sent } = h.server.pushService;

		await waitUntil(isOnScreen);
		ask('seen');
		await h.server.passForPush(90);
		expect(sent).toHaveLength(0);

		await look(page, 'hidden');
		await waitUntil(() => !isOnScreen());
		ask('locked');
		await h.server.passForPush(10);
		expect(sent).toHaveLength(1);

		await look(page, 'visible');
		await waitUntil(isOnScreen);
		await context.close();
	});

	it('crew closed → rings; tapped, it opens on that session', async () => {
		const { context, page, phone } = await turnOnAtHome();
		const { sent } = h.server.pushService;

		await page.close();
		await waitUntil(() => !isOnScreen());
		ask('closed');
		await h.server.passForPush(10);
		expect(sent).toHaveLength(1);

		const { notification } = JSON.parse(await phone.read(sent[0]!.body));
		const tapped = await context.newPage();

		watchPageErrors(tapped);
		await tapped.goto(notification.navigate);
		await waitForTitle(tapped, 'signals');
		await context.close();
	});

	it('did not get through → Settings says so, until a test does', async () => {
		const { context, page, item } = await openSettings();
		const failed = item.getByText("The last notification didn't get through.");

		await item.getByRole('button', { name: 'Turn on' }).click();
		await stateIs(page, 'on');
		await look(page, 'hidden');
		await waitUntil(() => !isOnScreen());
		h.server.pushService.answers.push(400);
		ask('lost');
		await h.server.passForPush(10);
		await look(page, 'visible');
		await failed.waitFor();

		await item.getByRole('button', { name: 'Send a test' }).click();
		await item.getByText('Sent.').waitFor();
		expect(await failed.count()).toBe(0);
		await page.reload();
		await stateIs(page, 'on');
		expect(await failed.count()).toBe(0);
		await context.close();
	});

	it('crew opened, or come back to → what the phone still shows is cleared', async () => {
		const { context, page } = await turnOnAtHome();
		const cleared = (times: number) =>
			page.waitForFunction(
				(wanted) => Number(localStorage.getItem('test.cleared')) >= wanted,
				times,
			);

		await context.addInitScript(() => {
			ServiceWorkerRegistration.prototype.getNotifications = async () => [
				{
					close: () =>
						localStorage.setItem(
							'test.cleared',
							String(Number(localStorage.getItem('test.cleared')) + 1),
						),
				} as Notification,
			];
		});
		await page.reload();
		await cleared(1);
		await page.evaluate(() => localStorage.removeItem('test.cleared'));
		await look(page, 'visible');
		await cleared(1);
		await context.close();
	});

	it('the page says it is on screen every 5 s, only while it is', async () => {
		const { context, page } = await openPhone('/chat');
		const said = () =>
			h.os.received.filter((frame) => frame.type === 'on_screen' && frame.on).length;

		await waitUntil(isOnScreen);
		await page.clock.install();
		await page.reload();
		await waitForTitle(page, HOME);
		await waitUntil(isOnScreen);
		const before = said();

		await page.clock.runFor(11_000);
		await waitUntil(() => said() >= before + 2);

		await look(page, 'hidden');
		await waitUntil(() => !isOnScreen());
		const last = said();

		await page.clock.runFor(60_000);
		// Its own frame comes after any the minute sent: one more, and no other.
		await look(page, 'visible');
		await waitUntil(isOnScreen);
		expect(said()).toBe(last + 1);
		await context.close();
	});

	it('tapped with words half typed → they are still in the box', async () => {
		const { context, page } = await openPhone(`/chat/session/${SIGNALS}`);
		const box = bigCard(page).locator('.os-box textarea');

		await waitForTitle(page, 'signals');
		await box.fill('half a thought');
		// The same tab, loaded at an address: what a tap is.
		await page.goto(h.server.url('/chat/home'));
		await waitForTitle(page, HOME);
		await page.goto(h.server.url(`/chat/session/${SIGNALS}`));
		await waitForTitle(page, 'signals');
		expect(await box.inputValue()).toBe('half a thought');
		await context.close();
	});

	const typeInSignals = async (page: Page, words: string) => {
		await waitForTitle(page, 'signals');
		await bigCard(page).locator('.os-box textarea').fill(words);
	};

	const wordsAfterTap = async (page: Page) => {
		await page.goto(h.server.url('/chat/home'));
		await waitForTitle(page, HOME);
		await page.goto(h.server.url(`/chat/session/${SIGNALS}`));
		await waitForTitle(page, 'signals');

		return bigCard(page).locator('.os-box textarea').inputValue();
	};

	it('left once and brought back whole, the words then sent → not in the box after a tap', async () => {
		const { context, page } = await openPhone(`/chat/session/${SIGNALS}`);

		await typeInSignals(page, 'run the deploy');
		await page.evaluate(() => dispatchEvent(new PageTransitionEvent('pagehide')));
		expect(await page.evaluate(() => sessionStorage.getItem('crew.drafts'))).toContain('deploy');
		await bigCard(page).locator('.os-box textarea').fill('');
		expect(await wordsAfterTap(page)).toBe('');
		await context.close();
	});

	it('tapped while the words are on their way → still in the box, since crew may not have them', async () => {
		const { context, page } = await openPhone(`/chat/session/${SIGNALS}`);
		let isAsked = false;

		await page.route('**/api/v1/**', (route) => {
			if (route.request().method() !== 'POST' || !route.request().postData()?.includes('deploy')) {
				return route.fallback();
			}

			// Never gets there.
			isAsked = true;
		});
		await typeInSignals(page, 'run the deploy');
		await bigCard(page).getByRole('button', { name: 'Send', exact: true }).click();
		await waitUntil(() => isAsked);
		expect(await wordsAfterTap(page)).toBe('run the deploy');
		await context.close();
	});

	it('tapped again before crew has loaded → the words are still kept', async () => {
		const { context, page } = await openPhone(`/chat/session/${SIGNALS}`);
		let isAsked = false;

		await typeInSignals(page, 'half a thought');
		await page.route('**/api/v1/os', () => {
			isAsked = true;
		});
		await page.goto(h.server.url('/chat/home'));
		await waitUntil(() => isAsked);
		await page.unroute('**/api/v1/os');
		expect(await wordsAfterTap(page)).toBe('half a thought');
		await context.close();
	});
});

describe('one half lost, then crew opened again', () => {
	useFreshServer('test');

	const has = async () => (await fetchPush()).phones.includes('p1');
	const forgetPhone = () =>
		fetch(h.server.url('/api/v1/push'), {
			method: 'DELETE',
			headers: {
				authorization: `Bearer ${PAGE_PHONE_KEY}`,
				origin: new URL(h.server.url()).origin,
			},
		});
	const subscribedWith = (page: Page) =>
		page.evaluate(() => localStorage.getItem('test.subscribed'));

	const turnOnInSettings = async () => {
		const opened = await openSettings();

		await opened.item.getByRole('button', { name: 'Turn on' }).click();
		await stateIs(opened.page, 'on');

		return opened;
	};

	it('the browser’s lost, or made for other keys → subscribed again, the choice kept', async () => {
		const { context, page, item } = await turnOnInSettings();
		const { publicKey } = await fetchPush();
		const saved = page.waitForResponse((reply) => reply.url().endsWith('/push/settings'));

		await item.getByRole('checkbox').click();
		await saved;

		for (const key of [null, 'AAAA']) {
			await page.evaluate(
				(to) =>
					to === null
						? localStorage.removeItem('test.subscribed')
						: localStorage.setItem('test.subscribed', to),
				key,
			);
			await page.reload();
			await stateIs(page, 'on');
			await page.waitForFunction(
				(wanted) => localStorage.getItem('test.subscribed') === wanted,
				publicKey,
			);
			expect(await item.getByRole('checkbox').isChecked()).toBe(true);
		}

		await context.close();
	});

	it('crew’s lost → a new subscription, since the old one may be dead, the choice kept', async () => {
		const { context, page, item } = await turnOnInSettings();
		const saved = page.waitForResponse((reply) => reply.url().endsWith('/push/settings'));

		await item.getByRole('checkbox').click();
		await saved;
		const made = () => page.evaluate(() => Number(localStorage.getItem('test.made')));

		await forgetPhone();
		expect(await has()).toBe(false);
		expect(await made()).toBe(1);
		await page.reload();
		await stateIs(page, 'on');
		expect(await has()).toBe(true);
		expect(await made()).toBe(2);
		// Its choice was lost with it: the phone knows it.
		expect(await item.getByRole('checkbox').isChecked()).toBe(true);
		await context.close();
	});

	it('a half lost, and no new one to be had then → had when crew is opened again', async () => {
		const { context, page } = await turnOnInSettings();

		await page.evaluate(() => {
			localStorage.removeItem('test.subscribed');
			localStorage.setItem('test.isOffline', '1');
		});
		await forgetPhone();
		await page.reload();
		await page.locator('[data-notifications]').getByRole('status').waitFor();
		expect(await has()).toBe(false);

		await page.evaluate(() => localStorage.removeItem('test.isOffline'));
		await page.reload();
		await stateIs(page, 'on');
		expect(await has()).toBe(true);
		await context.close();
	});

	it('turning on failed, and it came about later → nothing left of the failure', async () => {
		const { context, page, item } = await openSettings();

		await page.evaluate(() => localStorage.setItem('test.isOffline', '1'));
		await item.getByRole('button', { name: 'Turn on' }).click();
		await item.getByRole('status').waitFor();
		await page.evaluate(() => {
			localStorage.removeItem('test.isOffline');
			document.dispatchEvent(new Event('visibilitychange'));
		});
		await stateIs(page, 'on');
		expect(await item.getByRole('status').count()).toBe(0);
		await context.close();
	});

	it('crew forgets the phone while it subscribes anew → the choice is kept', async () => {
		const { context, page, item } = await turnOnInSettings();
		const saved = page.waitForResponse((reply) => reply.url().endsWith('/push/settings'));

		await item.getByRole('checkbox').click();
		await saved;
		await page.evaluate(() => localStorage.removeItem('test.subscribed'));
		await page.route('**/api/v1/push', async (route) => {
			if (route.request().method() === 'POST') {
				await forgetPhone();
			}

			await route.fallback();
		});
		await page.reload();
		await page.waitForFunction(() => localStorage.getItem('test.subscribed') !== null);
		await stateIs(page, 'on');
		expect(await item.getByRole('checkbox').isChecked()).toBe(true);
		await context.close();
	});

	it('finished turned off, its answer lost on the way → stays off', async () => {
		const { context, page, item } = await turnOnInSettings();
		const box = item.getByRole('checkbox');
		const saved = page.waitForResponse((reply) => reply.url().endsWith('/push/settings'));

		await box.click();
		await saved;
		await page.route('**/push/settings', async (route) => {
			await route.fetch();
			await route.abort();
		});
		await box.click();
		await item.getByRole('status').waitFor();
		await page.unroute('**/push/settings');
		await page.reload();
		await stateIs(page, 'on');
		expect(await box.isChecked()).toBe(false);
		expect(await page.evaluate(() => localStorage.getItem('crew.notificationsFinished'))).toBe(
			'off',
		);
		await context.close();
	});

	it('turning on failed, crew opened again → said, and it can be tried again', async () => {
		const { context, page, item } = await openSettings();

		await page.evaluate(() => localStorage.setItem('test.isOffline', '1'));
		await item.getByRole('button', { name: 'Turn on' }).click();
		await item.getByRole('status').waitFor();
		await page.reload();
		await stateIs(page, 'off');
		await item.getByRole('status').waitFor();

		await page.evaluate(() => localStorage.removeItem('test.isOffline'));
		await item.getByRole('button', { name: 'Turn on' }).click();
		await stateIs(page, 'on');
		await context.close();
	});

	it('turned off while the push service is silent → its late answer changes nothing', async () => {
		const { context, page, item } = await turnOnInSettings();
		const made = () => page.evaluate(() => Number(localStorage.getItem('test.made')));

		await page.clock.install();
		// Coming back to crew, the browser's half gone meanwhile.
		await page.evaluate(() => {
			localStorage.removeItem('test.subscribed');
			localStorage.setItem('test.isSilent', '1');
			addEventListener('test.silent', () => localStorage.setItem('test.isWaiting', '1'));
			document.dispatchEvent(new Event('visibilitychange'));
		});
		await page.waitForFunction(() => localStorage.getItem('test.isWaiting') === '1');
		await item.getByRole('button', { name: 'Turn off' }).click();
		await page.clock.runFor(21_000);
		await stateIs(page, 'off');
		await item.getByRole('button', { name: 'Turn on' }).waitFor();
		expect(await has()).toBe(false);

		await page.evaluate(() => dispatchEvent(new Event('test.answer')));
		await page.waitForFunction(() => localStorage.getItem('test.subscribed') !== null);
		expect(await made()).toBe(2);
		await page.waitForTimeout(500);
		expect(await has()).toBe(false);
		await context.close();
	});

	it('the browser’s lost, and no new one to be had → not said to be on', async () => {
		const { context, page, item } = await turnOnInSettings();

		await page.evaluate(() => {
			localStorage.removeItem('test.subscribed');
			localStorage.setItem('test.isOffline', '1');
		});
		await page.reload();
		await stateIs(page, 'off');
		await item.getByRole('status').waitFor();

		// Mended on coming back: the trouble goes with it.
		await page.evaluate(() => {
			localStorage.removeItem('test.isOffline');
			document.dispatchEvent(new Event('visibilitychange'));
		});
		await stateIs(page, 'on');
		expect(await item.getByRole('status').count()).toBe(0);
		await context.close();
	});

	it('off, then on again → still on when crew is next opened', async () => {
		const { context, page, item } = await turnOnInSettings();

		await item.getByRole('button', { name: 'Turn off' }).click();
		await stateIs(page, 'off');
		await item.getByRole('button', { name: 'Turn on' }).click();
		await stateIs(page, 'on');
		await page.reload();
		await stateIs(page, 'on');
		expect(await has()).toBe(true);
		await context.close();
	});

	it('turned off, though the browser kept its half → stays off', async () => {
		const { context, page, item } = await turnOnInSettings();

		await page.evaluate(() => localStorage.setItem('test.isStuck', '1'));
		await item.getByRole('button', { name: 'Turn off' }).click();
		await stateIs(page, 'off');
		await page.evaluate(() => localStorage.removeItem('test.isStuck'));
		await page.reload();
		await stateIs(page, 'off');
		expect(await has()).toBe(false);
		expect(await subscribedWith(page)).toBeNull();
		await context.close();
	});

	it.each([
		['refused at once', true],
		['never answered', false],
	])(
		'turned off out of crew’s reach, %s → off here at once, there when it is back',
		async (_name, isRefused) => {
			const { context, page, item } = await turnOnInSettings();
			let isAsked = false;

			await page.route('**/api/v1/push', (route) => {
				if (route.request().method() !== 'DELETE') {
					return route.fallback();
				}

				isAsked = true;

				return isRefused ? route.abort() : undefined;
			});
			await page.clock.install();
			await item.getByRole('button', { name: 'Turn off' }).click();
			await waitUntil(() => isAsked);
			await page.clock.runFor(5_500);
			await stateIs(page, 'off');
			expect(await subscribedWith(page)).toBeNull();
			expect(await has()).toBe(true);

			await page.unroute('**/api/v1/push');
			await page.reload();
			await stateIs(page, 'off');
			expect(await has()).toBe(false);
			await context.close();
		},
	);

	it('turned off with neither half to be had → still on, and said; off when it can be', async () => {
		const { context, page, item } = await turnOnInSettings();

		await page.evaluate(() => localStorage.setItem('test.isStuck', '1'));
		await page.route('**/api/v1/push', (route) =>
			route.request().method() === 'DELETE' ? route.abort() : route.fallback(),
		);
		await item.getByRole('button', { name: 'Turn off' }).click();
		await item.getByRole('status').waitFor();
		await stateIs(page, 'on');

		await page.evaluate(() => localStorage.removeItem('test.isStuck'));
		await page.unroute('**/api/v1/push');
		await page.reload();
		await stateIs(page, 'off');
		expect(await has()).toBe(false);
		await context.close();
	});

	it('crew out of reach when the card opens → a way to try again', async () => {
		const { context, page, item } = await turnOnInSettings();

		await page.route('**/api/v1/push', (route) => route.abort());
		// Settled first: a card still loading asks again by itself.
		await page.reload({ waitUntil: 'networkidle' });
		await item.getByRole('button', { name: 'Try again' }).waitFor();
		await page.unroute('**/api/v1/push');
		await item.getByRole('button', { name: 'Try again' }).click();
		await stateIs(page, 'on');
		expect(await item.getByRole('button', { name: 'Try again' }).count()).toBe(0);
		await context.close();
	});

	it('turned off → Home does not ask again', async () => {
		const { context, page, item } = await turnOnInSettings();

		await item.getByRole('button', { name: 'Turn off' }).click();
		await stateIs(page, 'off');
		await page.goto(h.server.url('/chat/home'), { waitUntil: 'networkidle' });
		await waitForTitle(page, HOME);
		expect(await page.locator('.os-hint-line', { hasText: 'Want to know' }).count()).toBe(0);
		await context.close();
	});

	it('removed from crew, then a notification tapped → what to do on the computer, no terminal', async () => {
		const { context, page } = await turnOnInSettings();

		await context.clearCookies();
		await page.goto(h.server.url(`/chat/session/${SIGNALS}`));
		await page.getByText('This phone is signed out of crew').waitFor();
		expect(await page.getByText('in a terminal').count()).toBe(0);
		await context.close();
	});

	it('never on → nothing is asked or subscribed', async () => {
		const { context, page } = await openSettings();

		await stateIs(page, 'off');
		expect(await subscribedWith(page)).toBeNull();
		expect(await page.evaluate(() => Notification.permission)).toBe('default');
		await context.close();
	});
});

describe('tapped for a session that is gone', () => {
	useFreshServer('test');

	const listWithout = (gone: string) => {
		const { order, sessions } = h.server.store.state;

		h.server.store.dispatch({
			type: 'worktrees',
			worktrees: order.flatMap((ref) => {
				const session = sessions[ref];

				return session && ref !== gone ? [session] : [];
			}),
		});
	};

	const CLOSED = `${FRONT}#1`;

	it('removed since, crew closed → Home, and why', async () => {
		h.server.store.dispatch({ type: 'worker_exited', ref: FRONT, error: null });
		listWithout(FRONT);
		await h.server.crew.runCrew('local', { type: 'rm_workstream', ref: FRONT, confirm: true });

		const { context, page } = await openQuiet(`/chat/session/${FRONT}`, PHONE);

		await page.getByText(`${FRONT} is no longer in crew.`).waitFor();
		await waitForTitle(page, 'need');
		await shoot(page, 'Notifications-gone');
		await context.close();
	});

	it('a task closed since, crew open → the card stays, and why', async () => {
		const { context, page } = await openPhone(`/chat/session/${SIGNALS}`);

		await waitForTitle(page, 'signals');
		await page.goto(h.server.url(chatSessionPath(CLOSED)));
		await page.getByText(`Task ${CLOSED} is closed.`).waitFor();
		await waitForTitle(page, 'signals');
		await context.close();
	});

	it('not listed yet, another card opened meanwhile → that one stays', async () => {
		const { order, sessions } = h.server.store.state;
		const all = order.flatMap((ref) => sessions[ref] ?? []);
		const { context, page } = await openPhone(`/chat/session/${SIGNALS}`);

		await waitForTitle(page, 'signals');
		h.server.store.dispatch({ type: 'worker_exited', ref: FRONT, error: null });
		listWithout(FRONT);
		await page.goto(h.server.url(`/chat/session/${FRONT}`));
		await page.getByText(`Opening ${FRONT} once crew lists it…`).waitFor();
		expect(new URL(page.url()).pathname).toBe(`/chat/session/${FRONT}`);
		await page.locator('.os-brand').click();
		await waitForTitle(page, 'Sessions');
		h.server.store.dispatch({ type: 'worktrees', worktrees: all });
		await bigCard(page).getByText('store-front').first().waitFor();
		await page.waitForTimeout(500);
		await waitForTitle(page, 'Sessions');
		await context.close();
	});

	it('not listed yet, the card shown removed meanwhile → still opened once it is', async () => {
		const { order, sessions } = h.server.store.state;
		const { context, page } = await openPhone(`/chat/session/${SIGNALS}`);

		await waitForTitle(page, 'signals');
		h.server.store.dispatch({ type: 'worker_exited', ref: FRONT, error: null });
		listWithout(FRONT);
		await page.goto(h.server.url(`/chat/session/${FRONT}`));
		await page.getByText(`Opening ${FRONT} once crew lists it…`).waitFor();
		await h.server.crew.runCrew('local', { type: 'rm_workstream', ref: SIGNALS, confirm: true });
		h.server.store.dispatch({ type: 'worker_exited', ref: SIGNALS, error: null });
		listWithout(SIGNALS);
		await page.getByText('so its session closed').waitFor();
		await waitForTitle(page, 'need');
		h.server.store.dispatch({
			type: 'worktrees',
			worktrees: order.flatMap((ref) => (ref === SIGNALS ? [] : (sessions[ref] ?? []))),
		});
		await waitForTitle(page, 'store-front');
		await context.close();
	});

	it('not listed yet, as crew starts → opened once it is', async () => {
		const { order, sessions } = h.server.store.state;
		const all = order.flatMap((ref) => sessions[ref] ?? []);

		h.server.store.dispatch({ type: 'worker_exited', ref: FRONT, error: null });
		listWithout(FRONT);

		const { context, page } = await openQuiet(`/chat/session/${FRONT}`, PHONE);

		await page.getByText('Opening…', { exact: true }).waitFor();
		h.server.store.dispatch({ type: 'worktrees', worktrees: all });
		await waitForTitle(page, 'store-front');
		await context.close();
	});
});
