import { describe, expect, it } from 'bun:test';
import { takeOver } from './hot-reload.js';

describe('takeOver', () => {
	it('the first run → nothing to end', async () => {
		const setEnd = await takeOver({ kept: {} });

		expect(setEnd).toBeFunction();
	});

	it('each run → the one before it ended first, once', async () => {
		const kept = {};
		const log: string[] = [];

		for (const name of ['one', 'two', 'three']) {
			const setEnd = await takeOver({ kept });

			log.push(`${name} starts`);
			setEnd(async () => {
				await Bun.sleep(1);
				log.push(`${name} ended`);
			});
		}

		expect(log).toEqual(['one starts', 'one ended', 'two starts', 'two ended', 'three starts']);
	});

	it('an edit while the run before still starts → waits for it, then ends it', async () => {
		const kept = {};
		const log: string[] = [];
		const setFirst = await takeOver({ kept });
		const second = takeOver({ kept }).then(() => log.push('two starts'));

		await Bun.sleep(5);
		expect(log).toEqual([]);

		setFirst(async () => {
			log.push('one ended');
		});
		await second;
		expect(log).toEqual(['one ended', 'two starts']);
	});

	it('the run before failed as it started → goes on without it', async () => {
		const kept = {};

		await takeOver({ kept });

		expect(await takeOver({ kept, startMs: 5 })).toBeFunction();
	});
});
