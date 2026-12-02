import { describe, expect, it } from 'bun:test';
import {
	buildRecapMessage,
	composeRecapFallback,
	describeWindow,
	type RecapInput,
} from './recap.js';

describe('describeWindow', () => {
	it('the time asked about, said the way it was asked', () => {
		expect(describeWindow(30)).toBe('the last 30 minutes');
		expect(describeWindow(60)).toBe('the last hour');
		expect(describeWindow(180)).toBe('the last 3 hours');
	});
});

const RECAP: RecapInput = {
	window: 'the last hour',
	isOneSession: false,
	sessions: [
		{
			ref: 'checkout-api/main',
			label: 'checkout api',
			status: 'idle',
			waits: ['asks: push to main?'],
			unheard: null,
			turns: [{ asked: 'run the retry tests', did: 'All retry tests pass.', ago: '5m' }],
		},
		{
			ref: 'store-front/main',
			label: 'store front',
			status: 'running',
			waits: [],
			unheard: 'The cart page renders again.',
			turns: [],
		},
	],
};

describe('buildRecapMessage', () => {
	it('the time asked about, then each session: status, what waits, what was not heard, its turns', () =>
		expect(buildRecapMessage(RECAP)).toBe(
			[
				'time asked about: the last hour',
				'about every active session',
				'session "checkout api" (idle)',
				'  waits on the developer, it asks: push to main?',
				'  5m ago — asked: run the retry tests — did: All retry tests pass.',
				'session "store front" (running)',
				'  said, not heard yet: The cart page renders again.',
			].join('\n'),
		));
});

describe('composeRecapFallback', () => {
	it("every wait first, then each session's latest, the unheard over its last turn", () => {
		const [checkout, store] = RECAP.sessions;
		const both: RecapInput = {
			...RECAP,
			sessions: [
				checkout!,
				{
					...store!,
					waits: ['wants to run git push'],
					turns: [{ asked: null, did: 'Older turn.', ago: '40m' }],
				},
			],
		};

		expect(composeRecapFallback(both)).toBe(
			'checkout api asks: push to main. store front wants to run git push. checkout api: All retry tests pass. store front: The cart page renders again.',
		);
	});

	it('nothing moved → said so for the time asked about', () =>
		expect(composeRecapFallback({ ...RECAP, window: 'the last 30 minutes', sessions: [] })).toBe(
			'Nothing new in the last 30 minutes.',
		));
});
