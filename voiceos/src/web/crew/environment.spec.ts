import { describe, expect, it } from 'bun:test';
import { describeBindingSource } from './environment.js';

describe('describeBindingSource', () => {
	it.each([
		['{{checkout-api}}', "checkout-api's URL"],
		['{{store-front/api}}', "store-front api's URL"],
		['{{store-front/api.port}}', "store-front api's port"],
		['{{signals.host}}', "signals's host"],
		['{{worktree}}', "the workstream's name"],
		['{{url:checkout-api}}', "checkout-api's URL"],
		['development', 'a fixed value'],
		['ws://{{signals.host}}/rtc', "signals's host, inside a longer value"],
	])('%s → %s', (value, words) => expect(describeBindingSource(value)).toBe(words));
});
