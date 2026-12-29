// The phone's side of a notification, in plain JS: the browser runs this file as it is, with the page
// closed. An iPhone from iOS 18.4 shows the message and opens its address without asking here.
const FALLBACK = {
	title: 'crew',
	body: 'A session needs you.',
	navigate: '/chat/home',
	tag: 'crew',
};

const readNotification = (event) => {
	try {
		return { ...FALLBACK, ...event.data.json().notification };
	} catch {
		return FALLBACK;
	}
};

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

// Always shows something: a browser takes the permission back from a page that is told and says nothing.
self.addEventListener('push', (event) => {
	const { title, body, navigate, tag } = readNotification(event);

	event.waitUntil(
		self.registration.showNotification(title, {
			body,
			tag,
			// A newer one of the same session rings too, not only the first.
			renotify: true,
			icon: '/icons/icon-192.png',
			data: { navigate },
		}),
	);
});

const open = async (address) => {
	const url = new URL(address, self.location.origin);

	// Only ever crew itself.
	if (url.origin !== self.location.origin) {
		return;
	}

	// Only the ones this worker controls: another cannot be moved, and bringing it to the front uses up
	// the one window a tap may open.
	const windows = await self.clients.matchAll({ type: 'window' });
	const shown = windows.find((each) => each.visibilityState === 'visible') ?? windows[0];

	if (shown) {
		try {
			await shown.focus();

			// Even when it says it is there: a window goes by the address it was loaded at, whatever
			// session it shows now.
			await shown.navigate(url.href);

			return;
		} catch {
			// Closed meanwhile: a new one, where the browser still lets this tap open it.
		}
	}

	await self.clients.openWindow(url.href);
};

self.addEventListener('notificationclick', (event) => {
	event.notification.close();
	event.waitUntil(open(event.notification.data.navigate));
});
