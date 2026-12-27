import { describe, expect, it } from 'bun:test';
import { configureLog } from '../log.js';
import { createRemovedSweep } from './removed.js';

configureLog({ quiet: true });

const createHarness = ({ held, gone }: { held: string[]; gone: string[] }) => {
	const asked: string[] = [];
	const ended: string[] = [];
	let endings = 0;
	const sweep = createRemovedSweep({
		listHeld: () => held,
		isRemoved: async (ref) => {
			asked.push(ref);

			return gone.includes(ref);
		},
		end: (ref) => ended.push(ref),
		onEnded: () => {
			endings += 1;
		},
	});

	return { sweep, asked, ended, endingsOf: () => endings };
};

describe('createRemovedSweep', () => {
	it('listed → never asked about', async () => {
		const { sweep, asked, ended, endingsOf } = createHarness({
			held: ['store-front/main'],
			gone: ['store-front/main'],
		});

		await sweep([{ ref: 'store-front/main' }]);

		expect(asked).toEqual([]);
		expect(ended).toEqual([]);
		expect(endingsOf()).toBe(0);
	});

	it('not listed, but crew still has it → left running', async () => {
		const { sweep, asked, ended } = createHarness({ held: ['store-front/main'], gone: [] });

		await sweep([]);

		expect(asked).toEqual(['store-front/main']);
		expect(ended).toEqual([]);
	});

	it('gone from crew → ended, and the list is read again once', async () => {
		const { sweep, ended, endingsOf } = createHarness({
			held: ['store-front/main', 'signals/main', 'admin/main'],
			gone: ['store-front/main', 'admin/main'],
		});

		await sweep([{ ref: 'signals/main' }]);

		expect(ended).toEqual(['store-front/main', 'admin/main']);
		expect(endingsOf()).toBe(1);
	});

	it('a listing while one is still asked about → not asked twice', async () => {
		const { sweep, asked } = createHarness({ held: ['store-front/main'], gone: [] });

		await Promise.all([sweep([]), sweep([])]);
		expect(asked).toEqual(['store-front/main']);

		await sweep([]);
		expect(asked).toHaveLength(2);
	});

	it('crew cannot be run → nothing ends, and the next listing asks again', async () => {
		let hasFailed = false;
		const ended: string[] = [];
		const sweep = createRemovedSweep({
			listHeld: () => ['store-front/main'],
			isRemoved: async () => {
				if (!hasFailed) {
					hasFailed = true;
					throw new Error('spawn crew ENOENT');
				}

				return true;
			},
			end: (ref) => ended.push(ref),
		});

		await sweep([]);
		expect(ended).toEqual([]);

		await sweep([]);
		expect(ended).toEqual(['store-front/main']);
	});
});
