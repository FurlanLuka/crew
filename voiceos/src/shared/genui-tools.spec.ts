import { describe, expect, it } from 'bun:test';
import { newsIdOf, refOfNewsId } from './genui-tools.js';

describe('newsIdOf', () => {
	it('a ref → named in the id and read back, machine included', () => {
		expect(newsIdOf('b1', 'vm1:store-front/main', 'i9')).toBe('turn:b1:vm1:store-front/main:i9');
		expect(refOfNewsId(newsIdOf('b1', 'vm1:store-front/main', 'i9'))).toBe('vm1:store-front/main');
	});

	it('a ref too long for the 200-character id → hashed, one id per turn, read back as no ref', () => {
		const ref = `store-front/${'x'.repeat(300)}`;
		const id = newsIdOf('b1', ref, 'i9');

		expect(id.length).toBeLessThanOrEqual(200);
		expect(id).not.toBe(newsIdOf('b1', ref, 'i10'));
		expect(id).not.toBe(newsIdOf('b1', `${ref}y`, 'i9'));
		expect(refOfNewsId(id)).toBeNull();
	});
});
