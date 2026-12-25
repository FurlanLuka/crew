import { describe, expect, it } from 'bun:test';
import { tick } from './test-support.js';
import { WordOrder } from './word-order.js';

describe('WordOrder', () => {
	it('released out of order → each still waits for every one before it', async () => {
		const order = new WordOrder();
		const went: string[] = [];
		const slots = ['first', 'second', 'third'].map((name) => {
			const slot = order.reserve();

			void slot.before.then(() => went.push(name));

			return slot;
		});
		await tick();
		expect(went).toEqual(['first']);

		slots[1]?.release();
		await tick();
		expect(went).toEqual(['first']);

		slots[0]?.release();
		await tick();
		expect(went).toEqual(['first', 'second', 'third']);
	});
});
