import { describe, expect, it } from 'bun:test';
import type { ApiStreamItem } from '../../api/schema.js';
import { mergePages } from './pages.js';

const item = (id: string): ApiStreamItem => ({
	id,
	at: Number(id.slice(1)),
	kind: 'notice',
	text: id,
});
const ids = (items: ApiStreamItem[]) => items.map((each) => each.id);

describe('mergePages', () => {
	it('nothing kept → the newest page as it is', () => {
		expect(ids(mergePages([], [item('n3'), item('n4')]) ?? [])).toEqual(['n3', 'n4']);
	});

	it('an earlier page overlapping the newest → each line once, in order', () => {
		const kept = [item('n1'), item('n2'), item('n3'), item('n4')];

		expect(ids(mergePages(kept, [item('n3'), item('n4'), item('n5')]) ?? [])).toEqual([
			'n1',
			'n2',
			'n3',
			'n4',
			'n5',
		]);
	});

	it('the newest page slid by a line → the line that slid out stays', () => {
		const kept = [item('n1'), item('n2'), item('n3'), item('n4')];

		expect(ids(mergePages(kept, [item('n2'), item('n3'), item('n4'), item('n5')]) ?? [])).toEqual([
			'n1',
			'n2',
			'n3',
			'n4',
			'n5',
		]);
	});

	it('the newest page jumped past everything kept → null: no gap shown as if it were whole', () => {
		const kept = [item('n1'), item('n2'), item('n3'), item('n4')];

		expect(mergePages(kept, [item('n6'), item('n7')])).toBeNull();
	});

	it('an empty newest page → what was kept', () => {
		expect(ids(mergePages([item('n1')], []) ?? [])).toEqual(['n1']);
	});
});
