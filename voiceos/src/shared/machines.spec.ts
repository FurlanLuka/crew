import { describe, expect, it } from 'bun:test';
import type { Machine, State } from './protocol.js';
import { createInitialState, createSession } from '../state/reducer.js';
import {
	diffMachines,
	isKnownMachineRef,
	isReachable,
	isValidHost,
	listWaitingRefs,
} from './machines.js';

const machine = (id: string, patch: Partial<Machine> = {}): Machine => ({
	id,
	host: id,
	name: id,
	status: 'connected',
	detail: null,
	since: 0,
	...patch,
});

const withSessions = (refs: string[], patch: Partial<State> = {}): State => ({
	...createInitialState(),
	sessions: Object.fromEntries(
		refs.map((ref) => [
			ref,
			createSession({
				ref,
				label: ref.replace(/^[^:]*:/, ''),
				branch: '',
				cwd: '/w',
				dirs: [],
				isPinned: false,
			}),
		]),
	),
	order: refs,
	...patch,
});

describe('isValidHost', () => {
	it('aliases and user@host pass', () => {
		expect(isValidHost('vm1')).toBe(true);
		expect(isValidHost('dev@vm1.example.com')).toBe(true);
	});

	it('anything ssh could read as an option, or a shell word, is refused', () => {
		expect(isValidHost('-oProxyCommand=touch')).toBe(false);
		expect(isValidHost('vm1; rm -rf')).toBe(false);
		expect(isValidHost('')).toBe(false);
	});
});

describe('diffMachines', () => {
	const vm1 = { id: 'vm1', host: 'vm1', name: 'vm1' };

	it('added → started; removed → stopped', () => {
		expect(diffMachines([], [vm1])).toEqual({ start: [vm1], stop: [] });
		expect(diffMachines([vm1], [])).toEqual({ start: [], stop: ['vm1'] });
	});

	it('renamed → neither: the link stays up', () => {
		expect(diffMachines([vm1], [{ ...vm1, name: 'Build box' }])).toEqual({ start: [], stop: [] });
	});

	it('another host under the same id → restarted', () => {
		const moved = { ...vm1, host: 'dev@vm1.example.com' };

		expect(diffMachines([vm1], [moved])).toEqual({ start: [moved], stop: ['vm1'] });
	});
});

describe('isKnownMachineRef', () => {
	const state = withSessions([], { machines: { vm1: machine('vm1') } });

	it('this Mac or a known machine → true; an unknown machine → false', () => {
		expect(isKnownMachineRef(state, 'crew/main')).toBe(true);
		expect(isKnownMachineRef(state, 'vm1:crew/main')).toBe(true);
		expect(isKnownMachineRef(state, 'gpu:crew/main')).toBe(false);
	});
});

describe('isReachable', () => {
	it('this Mac always; another machine only when connected', () => {
		const state = withSessions([], { machines: { vm1: machine('vm1', { status: 'syncing' }) } });

		expect(isReachable(state, 'store/main')).toBe(true);
		expect(isReachable(state, 'vm1:store/main')).toBe(false);
		expect(isReachable({ ...state, machines: { vm1: machine('vm1') } }, 'vm1:store/main')).toBe(
			true,
		);
	});

	it('a machine that is gone → not reachable', () => {
		expect(isReachable(withSessions([]), 'vm9:store/main')).toBe(false);
	});
});

describe('listWaitingRefs', () => {
	const base = withSessions(['store/main', 'store/wrk1', 'vm1:store/main'], {
		machines: { vm1: machine('vm1') },
	});
	const state: State = {
		...base,
		asks: [
			{ id: 'a', ref: 'vm1:store/main', at: 1, kind: 'plan', input: {}, plan: 'p' },
			{ id: 'b', ref: 'vm1:store/main', at: 1, kind: 'plan', input: {}, plan: 'q' },
		],
		sessions: {
			...base.sessions,
			'store/wrk1': { ...base.sessions['store/wrk1']!, needsUser: { text: 'which one?', at: 1 } },
		},
	};

	it('asks and a "needs you" line, each session once, in session order', () => {
		expect(listWaitingRefs(state)).toEqual(['store/wrk1', 'vm1:store/main']);
	});

	it("a setup session's ask or question → not waiting on voice: Set up's chat shows it", () => {
		const withSetup = withSessions(['setup', 'store/main', 'vm1:setup'], {
			machines: { vm1: machine('vm1') },
		});
		const asking: State = {
			...withSetup,
			asks: [{ id: 's', ref: 'setup', at: 1, kind: 'plan', input: {}, plan: 'p' }],
			sessions: {
				...withSetup.sessions,
				'vm1:setup': { ...withSetup.sessions['vm1:setup']!, needsUser: { text: 'which?', at: 1 } },
			},
		};

		expect(listWaitingRefs(asking)).toEqual([]);
	});

	it('one machine → only its sessions', () => {
		expect(listWaitingRefs(state, 'vm1')).toEqual(['vm1:store/main']);
		expect(listWaitingRefs(state, 'local')).toEqual(['store/wrk1']);
	});
});
