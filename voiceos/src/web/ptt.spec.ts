import { describe, expect, it } from 'bun:test';
import { PttBuffer } from './ptt.js';

const createChunk = (id: number, samples = 100) => {
	// Most tests run at 1 kHz, which keeps the numbers readable: 100 samples = 100 ms.
	return new Int16Array(samples).fill(id);
};

const readIds = (chunks: Int16Array[]) => chunks.map((chunk) => chunk[0]);

describe('PttBuffer', () => {
	it('press → nothing from before it is sent, only what comes after', () => {
		const buffer = new PttBuffer(1000);

		buffer.push(createChunk(1));
		expect(buffer.press()).toEqual({ shouldStopFirst: false });
		expect(readIds(buffer.push(createChunk(2)).send)).toEqual([2]);
	});

	it('idle → nothing sent', () => {
		const buffer = new PttBuffer(1000);
		expect(buffer.push(createChunk(1))).toEqual({ send: [], shouldStop: false });
	});

	it('talking → every chunk sent as it comes', () => {
		const buffer = new PttBuffer(1000);
		buffer.press();
		expect(readIds(buffer.push(createChunk(7)).send)).toEqual([7]);
	});

	it('release → 250 ms more is sent, then stop, then idle again', () => {
		const buffer = new PttBuffer(1000);
		buffer.press();
		buffer.release();
		expect(buffer.push(createChunk(1))).toMatchObject({ shouldStop: false });
		expect(buffer.push(createChunk(2))).toMatchObject({ shouldStop: false });
		const last = buffer.push(createChunk(3));
		expect(readIds(last.send)).toEqual([3]);
		expect(last.shouldStop).toBe(true);
		expect(buffer.isTalking).toBe(false);
		expect(buffer.push(createChunk(4))).toEqual({ send: [], shouldStop: false });
	});

	it('press during the tail → the previous dictation is ended first', () => {
		const buffer = new PttBuffer(1000);
		buffer.press();
		buffer.release();
		buffer.push(createChunk(1));
		expect(buffer.press()).toEqual({ shouldStopFirst: true });
		expect(buffer.push(createChunk(2))).toMatchObject({ shouldStop: false });
	});

	it('release without a press → ignored', () => {
		const buffer = new PttBuffer(1000);
		buffer.release();
		expect(buffer.isTalking).toBe(false);
	});
});
