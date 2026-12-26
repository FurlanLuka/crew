import { describe, expect, it } from 'bun:test';
import { LOCAL_MACHINE } from '../../../shared/machine-ref.js';
import { describeFixRequest, describeRepoFix, describeRepoSetUp } from './ask-crew.js';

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

describe("a repo's requests", () => {
	const PARAMS = { ref: 'signals', machineTitle: 'Build box' };

	it('this Mac is not named; another machine is; a headline’s full stop is not doubled', () => {
		expect(describeRepoFix({ ...PARAMS, machine: LOCAL_MACHINE, headline: 'web died.' })).toBe(
			'Fix signals, its check failed: web died.',
		);
		expect(describeRepoFix({ ...PARAMS, machine: 'vm1', headline: 'web died' })).toBe(
			'Fix signals on Build box, its check failed: web died.',
		);
		expect(describeRepoSetUp({ ...PARAMS, machine: LOCAL_MACHINE })).toStartWith(
			'Set up signals: ',
		);
		expect(describeRepoSetUp({ ...PARAMS, machine: 'vm1' })).toStartWith(
			'Set up signals on Build box: ',
		);
	});
});
