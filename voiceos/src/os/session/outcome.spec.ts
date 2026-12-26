import { describe, expect, it } from 'bun:test';
import { toolErrorCodeSchema } from '../../shared/os-protocol.js';
import {
	askToSettle,
	codeOf,
	DELIVERED,
	done,
	needsConfirmation,
	isUnspoken,
	outcomeCodeSchema,
	refused,
	shown,
	SUPERSEDED,
	toOmnioResult,
	withPrefix,
} from './outcome.js';

describe('toOmnioResult', () => {
	it.each([
		['done', done('Here.'), '{"done":true,"speech":"Here."}'],
		[
			'waiting for a yes',
			needsConfirmation('Disable Kofi?'),
			'{"done":false,"speech":"Disable Kofi?","ask":"Disable Kofi?","needs_confirmation":true}',
		],
		[
			'a question to settle what was meant',
			askToSettle('AMBIGUOUS_ACTION', 'Did you mean the admins?'),
			'{"done":false,"speech":"Did you mean the admins?","reason":"AMBIGUOUS_ACTION","ask":"Did you mean the admins?"}',
		],
		[
			'refused',
			refused('STALE_ACTION', 'That changed.'),
			'{"done":false,"speech":"That changed.","reason":"STALE_ACTION"}',
		],
		['superseded', SUPERSEDED, '{"done":false,"speech":"","reason":"SUPERSEDED"}'],
		['words sent to a pane', DELIVERED, '{"done":true,"speech":"","reason":"DELIVERED"}'],
		['shown on screen', shown(done('Back.')), '{"done":true,"speech":"","reason":"SHOWN"}'],
	] as const)('%s → the exact wire JSON Omnio reads', (_name, outcome, json) => {
		expect(JSON.stringify(toOmnioResult(outcome))).toBe(json);
	});
});

it('words sent to a pane → nothing is said for them', () => {
	expect(isUnspoken(DELIVERED)).toBe(true);
	expect(isUnspoken(done('Here.'))).toBe(false);
});

describe('codeOf', () => {
	it.each([
		['done', done('Here.'), null],
		['waiting for a yes', needsConfirmation('Sure?'), null],
		['a question', askToSettle('MISSING_VALUE', 'Which role?'), 'MISSING_VALUE'],
		['refused', refused('NOT_OPEN', "That isn't open."), 'NOT_OPEN'],
		['superseded', SUPERSEDED, 'SUPERSEDED'],
		['words sent to a pane', DELIVERED, 'DELIVERED'],
	] as const)('%s → %p', (_name, outcome, code) => {
		expect(codeOf(outcome)).toBe(code);
	});
});

describe('withPrefix', () => {
	it.each([
		[
			'a refusal',
			refused('UNKNOWN_TOOL', "That isn't available here."),
			"Okay. That isn't available here.",
		],
		['done', done('Cleared.'), 'Okay. Cleared.'],
		['superseded: still says nothing', SUPERSEDED, ''],
		['words sent to a pane: nor this', DELIVERED, ''],
	] as const)('%s → %j', (_name, outcome, speech) => {
		expect(withPrefix('Okay. ', outcome).speech).toBe(speech);
	});

	it('no prefix → the same outcome', () => {
		const outcome = done('Here.');

		expect(withPrefix('', outcome)).toBe(outcome);
	});
});

describe('outcomeCodeSchema', () => {
	it('every tool error code is an outcome code: a failed load passes its reason through', () => {
		for (const code of toolErrorCodeSchema.options) {
			expect(outcomeCodeSchema.safeParse(code).success).toBe(true);
		}
	});
});
