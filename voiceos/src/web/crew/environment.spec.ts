import { describe, expect, it } from 'bun:test';
import { describeBindingSource, describeEnvSource } from './environment.js';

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

describe('describeEnvSource', () => {
	const row = { var: 'API_URL', server: '', value: 'http://localhost:54012' };

	it('set here, wired to a repo, or why there is none; a fixed value is never shown', () => {
		expect(describeEnvSource({ ...row, source: 'override', detail: 'worktree override' })).toBe(
			'set here',
		);
		expect(describeEnvSource({ ...row, source: 'binding', detail: 'from store-api (api)' })).toBe(
			'from store-api (api)',
		);
		expect(describeEnvSource({ ...row, source: 'binding', detail: '{{worktree}}' })).toBe(
			"the workstream's name",
		);
		expect(describeEnvSource({ ...row, source: 'binding', detail: 'literal' })).toBe(
			'a fixed value',
		);
		expect(
			describeEnvSource({
				...row,
				source: 'unresolved',
				detail: 'signals is not in this workspace',
			}),
		).toBe('signals is not in this workstream');

		const malformed = '{{store-api.api}}: .api is not url, host or port';

		expect(describeEnvSource({ ...row, source: 'unresolved', detail: malformed })).toBe(malformed);
	});
});
