import { describe, expect, it } from 'bun:test';
import { type BarItem, readDropTarget, readDropZone, readKeyMove } from './bar-moves.js';

const tab = (ref: string): BarItem => ({ kind: 'session', ref });

const items: BarItem[] = [tab('a/main'), tab('b/main'), tab('c/main')];

describe('readDropZone', () => {
	it('the left half → before; the right half → after', () => {
		expect(readDropZone(40, 100)).toBe('before');
		expect(readDropZone(60, 100)).toBe('after');
	});
});

describe('readDropTarget', () => {
	it('before a tab → before it; after it → before the next, never before the one carried; last → the end', () => {
		expect(readDropTarget(items, 'c/main', 'a/main', 'before')).toBe('a/main');
		expect(readDropTarget(items, 'a/main', 'b/main', 'after')).toBe('c/main');
		expect(readDropTarget(items, 'b/main', 'a/main', 'after')).toBe('c/main');
		expect(readDropTarget(items, 'a/main', 'c/main', 'after')).toBeNull();
	});
});

describe('readKeyMove', () => {
	it('Alt+← and Alt+→ → one place along; at an end, no move', () => {
		expect(readKeyMove(items, 'c/main', -1)).toEqual({ before: 'b/main' });
		expect(readKeyMove(items, 'a/main', 1)).toEqual({ before: 'c/main' });
		expect(readKeyMove(items, 'b/main', 1)).toEqual({ before: null });
		expect(readKeyMove(items, 'a/main', -1)).toBeNull();
		expect(readKeyMove(items, 'c/main', 1)).toBeNull();
	});
});
