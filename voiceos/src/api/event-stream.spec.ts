import { describe, expect, it } from 'bun:test';
import { configureLog } from '../log.js';
import { Store } from '../state/store.js';
import { createEventHub } from './event-stream.js';

configureLog({ quiet: true });

const TOKEN_CALLER = { phoneId: null };

const hubOf = (store: Store) =>
	createEventHub({
		store,
		isStillAuthorized: () => true,
		heartbeatMs: 20,
		maxStreamsPerCaller: 2,
	});

const openOn = (hub: ReturnType<typeof hubOf>) => {
	const controller = new AbortController();
	const response = hub.open({
		request: new Request('http://localhost/api/v1/events', { signal: controller.signal }),
		caller: TOKEN_CALLER,
	});

	return response;
};

// Reads every chunk as it comes, as a browser tab does; resolves when the stream ends.
const readAll = (response: Response): Promise<void> => {
	const reader = response.body!.getReader();

	const next = async (): Promise<void> => {
		const { done } = await reader.read();

		return done ? undefined : next();
	};

	return next();
};

describe('one caller past its cap', () => {
	it('every stream read → the new one refused, none ended: no tab ends another, round and round', async () => {
		const hub = hubOf(new Store());
		const ended: string[] = [];

		for (const name of ['a', 'b']) {
			void readAll(openOn(hub)!).then(() => ended.push(name));
		}

		await Bun.sleep(70);
		expect(openOn(hub)).toBeNull();
		await Bun.sleep(10);
		expect(ended).toEqual([]);
		expect(hub.count()).toBe(2);
		hub.stop();
	});

	it('one stream nothing read from since a heartbeat → that one ended for the new one', async () => {
		const hub = hubOf(new Store());
		const live = openOn(hub)!;
		// Opened and never read: its hello waits in the queue, as on a phone that lost its network.
		const dead = openOn(hub)!;
		let isLiveEnded = false;

		void readAll(live).then(() => {
			isLiveEnded = true;
		});
		await Bun.sleep(70);

		const fresh = openOn(hub);

		expect(fresh).not.toBeNull();
		expect(hub.count()).toBe(2);

		const reader = dead.body!.getReader();
		let isDeadEnded = false;

		// Its queued bytes come out, then the end.
		while (!isDeadEnded) {
			isDeadEnded = (await reader.read()).done;
		}

		expect(isLiveEnded).toBe(false);
		hub.stop();
	});

	it('a new stream, no heartbeat yet → never counted dead', async () => {
		const hub = hubOf(new Store());

		openOn(hub);
		openOn(hub);
		expect(openOn(hub)).toBeNull();
		hub.stop();
	});
});
