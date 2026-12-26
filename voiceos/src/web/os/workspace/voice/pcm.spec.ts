import { describe, expect, it } from 'bun:test';
import { base64ToPcm16, floatToPcm16, playedSeconds, resample } from './pcm.js';

describe('resample', () => {
	it('48 kHz to 16 kHz → a third of the samples; a constant stays constant', () => {
		const out = resample(new Float32Array(480).fill(0.5), 48_000, 16_000);

		expect(out).toHaveLength(160);
		expect([...out].every((v) => Math.abs(v - 0.5) < 1e-6)).toBe(true);
	});

	it('the same rate → the same buffer', () => {
		const input = new Float32Array([0.1, 0.2]);

		expect(resample(input, 16_000, 16_000)).toBe(input);
	});
});

describe('floatToPcm16', () => {
	it('full scale and beyond → clipped to the int16 range', () => {
		expect([...floatToPcm16(new Float32Array([1, -1, 2, -2, 0]))]).toEqual([
			32767, -32768, 32767, -32768, 0,
		]);
	});
});

describe('base64ToPcm16', () => {
	it('little-endian bytes → samples', () => {
		expect([...base64ToPcm16(btoa(String.fromCharCode(0x01, 0x00, 0xff, 0x7f)))]).toEqual([
			1, 32767,
		]);
	});
});

describe('playedSeconds', () => {
	it.each([
		['not started', null, 5, 0],
		['halfway', 2, 3.5, 1.5],
		['past the end', 2, 10, 3],
	] as const)('%s → %d s', (_name, startedAt, now, expected) => {
		expect(playedSeconds({ startedAt, now, totalSeconds: 3 })).toBe(expected);
	});
});
