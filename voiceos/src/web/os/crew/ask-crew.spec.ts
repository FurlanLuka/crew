import { describe, expect, it } from 'bun:test';
import { LOCAL_MACHINE } from '../../../shared/machine-ref.js';
import { describeFixRequest } from './ask-crew.js';

describe('describeFixRequest', () => {
	const PARAMS = { ref: 'store-front/main', headline: 'web died.', machineTitle: 'Build box' };

	it('this Mac → the workstream and what is wrong', () =>
		expect(describeFixRequest({ ...PARAMS, machine: LOCAL_MACHINE })).toBe(
			'In store-front/main: web died. Fix it.',
		));

	it('another machine → named, so the fix never lands on this one', () =>
		expect(describeFixRequest({ ...PARAMS, machine: 'vm1' })).toBe(
			'In store-front/main on Build box: web died. Fix it.',
		));
});
