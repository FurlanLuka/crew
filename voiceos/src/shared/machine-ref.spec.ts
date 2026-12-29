import { describe, expect, it } from 'bun:test';
import {
	baseRef,
	isTaskRef,
	taskNumberOf,
	toTaskRef,
	isSetupRef,
	joinRef,
	machineOf,
	readMachine,
	refOn,
	splitRef,
	toLocalRef,
	hasChangelog,
} from './machine-ref.js';

describe('splitRef', () => {
	it('a local ref → no machine, its workspace and worktree', () => {
		expect(splitRef('store-front/wrk1')).toEqual({
			machine: null,
			local: 'store-front/wrk1',
			workspace: 'store-front',
			worktree: 'wrk1',
			task: null,
		});
	});

	it('a remote ref → the machine, then the ref as that machine knows it', () => {
		expect(splitRef('vm1:store-front/wrk1')).toEqual({
			machine: 'vm1',
			local: 'store-front/wrk1',
			workspace: 'store-front',
			worktree: 'wrk1',
			task: null,
		});
	});

	it('a remote setup session → workspace setup, no worktree', () => {
		expect(splitRef('vm1:setup')).toEqual({
			machine: 'vm1',
			local: 'setup',
			workspace: 'setup',
			worktree: '',
			task: null,
		});
	});
});

describe('machineOf / toLocalRef', () => {
	it('a prefixed ask id → the machine, and the id the remote gave it', () => {
		expect(machineOf('vm1:ask-store-front/wrk1-3-99')).toBe('vm1');
		expect(toLocalRef('vm1:ask-store-front/wrk1-3-99')).toBe('ask-store-front/wrk1-3-99');
	});

	it('a local ask id → no machine', () => {
		expect(machineOf('ask-store-front/wrk1-3-99')).toBeNull();
	});
});

describe('refOn', () => {
	it.each([
		['local', 'store/main', 'store/main'],
		['local', 'setup', 'setup'],
		['vm1', 'store/main', 'vm1:store/main'],
		['vm1', 'setup', 'vm1:setup'],
	])('%s, %s → %s', (machine, local, ref) => {
		expect(refOn(machine, local)).toBe(ref);
	});
});

describe('joinRef', () => {
	it('no machine → the ref unchanged', () => {
		expect(joinRef(null, 'store/main')).toBe('store/main');
	});

	it('joined then split → the same parts', () => {
		expect(toLocalRef(joinRef('vm2', 'store/main'))).toBe('store/main');
		expect(machineOf(joinRef('vm2', 'store/main'))).toBe('vm2');
	});
});

describe('isSetupRef / readMachine', () => {
	it('setup on any machine is a setup session', () => {
		expect(isSetupRef('setup')).toBe(true);
		expect(isSetupRef('vm1:setup')).toBe(true);
		expect(isSetupRef('setup/main')).toBe(false);
	});

	it('readMachine → local for this Mac, the id otherwise', () => {
		expect(readMachine('store/main')).toBe('local');
		expect(readMachine('vm1:store/main')).toBe('vm1');
	});
});

describe('task refs', () => {
	it('[machine:]project/workstream#n → the workstream and the number', () => {
		expect(splitRef('vm1:store-front/wrk1#3')).toEqual({
			machine: 'vm1',
			local: 'store-front/wrk1#3',
			workspace: 'store-front',
			worktree: 'wrk1',
			task: 3,
		});
		expect(splitRef('store-front/main#12').task).toBe(12);
	});

	it.each([
		['store-front/main#3', 'store-front/main'],
		['vm1:store-front/main#3', 'vm1:store-front/main'],
		['vm1:store-front/main', 'vm1:store-front/main'],
		['setup', 'setup'],
		['chat/3fa9c1', 'chat/3fa9c1'],
		// Not a number: not a task, left whole.
		['store-front/main#x', 'store-front/main#x'],
		['store-front/main#0', 'store-front/main#0'],
	])('baseRef(%s) → %s', (ref, base) => {
		expect(baseRef(ref)).toBe(base);
	});

	it('toTaskRef, isTaskRef and taskNumberOf agree', () => {
		const ref = toTaskRef('vm1:store-front/main', 7);

		expect(ref).toBe('vm1:store-front/main#7');
		expect(isTaskRef(ref)).toBe(true);
		expect(taskNumberOf(ref)).toBe(7);
		expect(toTaskRef(ref, 2)).toBe('vm1:store-front/main#2');
		expect(isTaskRef('store-front/main')).toBe(false);
		expect(toLocalRef(ref)).toBe('store-front/main#7');
	});
});

describe('hasChangelog', () => {
	it.each([
		['store-front/main', true],
		['vm1:store-front/main', true],
		['store-front/main#3', true],
		['setup', false],
		['vm1:setup', false],
		['chat/a1', false],
	] as const)('%s → %p', (ref, has) => {
		expect(hasChangelog(ref)).toBe(has);
	});
});
