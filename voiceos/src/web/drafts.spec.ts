import { describe, expect, it } from 'bun:test';
import { readDraft, writeDraft } from './drafts.js';

describe('drafts', () => {
	it('a screen with nothing typed → an empty box', () => {
		expect(readDraft({}, 'session:store-front/main')).toBe('');
	});

	it("words typed on one screen → only that screen's box has them", () => {
		const drafts = writeDraft({}, 'session:store-front/main', 'check the retries');

		expect(readDraft(drafts, 'session:store-front/main')).toBe('check the retries');
		expect(readDraft(drafts, 'session:checkout-api/main')).toBe('');
	});

	it('an update from what is typed → applied to that screen alone', () => {
		const drafts = writeDraft(
			{ 'session:store-front/main': 'check', 'session:checkout-api/main': 'other' },
			'session:store-front/main',
			(typed) => `${typed} the retries`,
		);

		expect(drafts).toEqual({
			'session:store-front/main': 'check the retries',
			'session:checkout-api/main': 'other',
		});
	});

	it('a box emptied → its entry goes', () => {
		expect(writeDraft({ active: 'keep me' }, 'active', '')).toEqual({});
	});
});
