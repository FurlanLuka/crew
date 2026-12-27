import { describe, expect, it } from 'bun:test';
import { isSameFolder } from './folder-id.js';

describe('isSameFolder', () => {
	const born = { disk: '1:7', bornMs: 100, changedMs: 150 };

	it.each([
		['a file made in it', { ...born, changedMs: 900 }, true],
		['another folder', { ...born, disk: '1:8' }, false],
		['deleted, and its number given again', { ...born, bornMs: 800, changedMs: 900 }, false],
		['a disk with no birth times', { ...born, bornMs: 0, changedMs: 900 }, true],
		['deleted, and made again empty', { ...born, bornMs: 900, changedMs: 900 }, false],
	])('%s', (_, now, isSame) => expect(isSameFolder(born, now)).toBe(isSame));

	it('a disk that says the last change for the birth → the same folder', () => {
		const before = { ...born, bornMs: 150 };

		expect(isSameFolder(before, { ...born, bornMs: 900, changedMs: 900 })).toBe(true);
	});
});
