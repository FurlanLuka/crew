import { describe, expect, it } from 'bun:test';
import { type Kept, keepPort, onEnd, readPort, runAnew } from './hot-reload.js';

const setup = () => {
	const kept: Kept = {};
	const log: string[] = [];
	const starts =
		(name: string, startMs = 0) =>
		async () => {
			log.push(`${name} starts`);
			onEnd(async () => {
				await Bun.sleep(1);
				log.push(`${name} ended`);
			}, kept);
			await Bun.sleep(startMs);
		};

	return { kept, log, starts };
};

describe('runAnew', () => {
	it('each run → the one before it ended first, once', async () => {
		const { kept, log, starts } = setup();

		for (const name of ['one', 'two', 'three']) {
			await runAnew(starts(name), kept);
		}

		expect(log).toEqual(['one starts', 'one ended', 'two starts', 'two ended', 'three starts']);
	});

	it('edits while the run before still starts → it is ended once up, and only the last one starts', async () => {
		const { kept, log, starts } = setup();

		await Promise.all([
			runAnew(starts('one', 10), kept),
			runAnew(starts('two'), kept),
			runAnew(starts('three'), kept),
		]);

		expect(log).toEqual(['one starts', 'one ended', 'three starts']);
	});

	it("what a run starts after an edit came → is that run's still, its port too", async () => {
		const { kept, log, starts } = setup();
		const ports: number[] = [];
		const slow = async () => {
			await Bun.sleep(10);
			await starts('one')();
			keepPort(4100, kept);
		};

		await Promise.all([
			runAnew(slow, kept),
			runAnew(async () => {
				ports.push(readPort(kept));
				await starts('two')();
			}, kept),
		]);

		expect(log).toEqual(['one starts', 'one ended', 'two starts']);
		expect(ports).toEqual([4100]);
	});

	it('a run that fails as it starts → what it had started is ended by the next', async () => {
		const { kept, log, starts } = setup();
		const failing = async () => {
			await starts('one')();

			throw new Error('typo');
		};

		await expect(runAnew(failing, kept)).rejects.toThrow('typo');
		await runAnew(starts('two'), kept);

		expect(log).toEqual(['one starts', 'one ended', 'two starts']);
	});

	it('a step that fails → the others go on, and the next run starts', async () => {
		const { kept, log, starts } = setup();

		await runAnew(async () => {
			onEnd(() => {
				throw new Error('gone');
			}, kept);
			await starts('one')();
		}, kept);
		await runAnew(starts('two'), kept);

		expect(log).toEqual(['one starts', 'one ended', 'two starts']);
	});

	it('a start that hangs → the next edit ends it and starts all the same', async () => {
		const { kept, log, starts } = setup();
		const hanging = async () => {
			await starts('one')();
			await new Promise(() => {});
		};

		void runAnew(hanging, kept);
		await runAnew(starts('two'), kept, 5);

		expect(log).toEqual(['one starts', 'one ended', 'two starts']);
	});

	it('the port it got → the next run asks for the same', async () => {
		const { kept } = setup();
		const ports: number[] = [];

		for (const port of [4100, 4200]) {
			await runAnew(async () => {
				ports.push(readPort(kept));
				keepPort(port, kept);
			}, kept);
		}

		expect(ports).toEqual([0, 4100]);
	});
});
