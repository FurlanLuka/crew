import { describe, expect, it } from 'bun:test';
import type { StreamItem } from '../../shared/protocol.js';
import { findFocus, type FocusTarget } from './focus.js';

const TARGETS: FocusTarget[] = [
	...['store/main', 'store/wrk1', 'signals/main'].map((ref) => ({ ref, machineName: null })),
	...['vm1:store/main', 'vm1:infra/main'].map((ref) => ({ ref, machineName: 'Build box' })),
];

let next = 0;
const bash = (command: string): StreamItem => ({
	id: `t${next++}`,
	at: 0,
	kind: 'tool',
	name: 'Bash',
	summary: `run ${command}`,
});
const said = (text: string): StreamItem => ({ id: `u${next++}`, at: 0, kind: 'user', text });
const reply = (text: string): StreamItem => ({ id: `r${next++}`, at: 0, kind: 'text', text });

const refOf = (stream: StreamItem[]) => findFocus({ stream, targets: TARGETS });

describe('findFocus', () => {
	it.each([
		['crew dev check store/wrk1', 'store/wrk1'],
		['crew verify store/main --json', 'store/main'],
		['cd /tmp && crew run store/wrk1 store-api -- pnpm test', 'store/wrk1'],
		['crew dev start signals', 'signals/main'],
		['crew ls repos; crew dev start signals; echo done', 'signals/main'],
		['crew dev start store', null],
		// A repo may be called what a project is.
		['crew check repo signals', null],
		['crew --json rm repo signals', null],
		['crew dev add signals --name=web', null],
		['crew add binding signals --var=API_URL --url=store-api', null],
		['crew env other/main store-api', null],
		['ls ~/.crew/workspaces/store/main/store-api', null],
		['git log crew/store/wrk1/store-api', null],
		['crew dev logs other/main web > store/wrk1.log', null],
		['crew dev check store/wrk1.', 'store/wrk1'],
	])('%s → %s', (command, ref) => expect(refOf([bash(command)])).toBe(ref));

	it.each([
		['crew server machines run vm1 -- dev check store/main', 'vm1:store/main'],
		['crew server machines run vm1 -- dev start infra', 'vm1:infra/main'],
		// It lists no such workstream there.
		['crew server machines run vm1 -- verify store/wrk1', null],
		['crew verify infra/main', null],
	])('on another machine: %s → %s', (command, ref) => expect(refOf([bash(command)])).toBe(ref));

	it.each([
		['fix store/main', 'store/main'],
		['fix store/main on Build box', 'vm1:store/main'],
		['fix infra/main', 'vm1:infra/main'],
	])('words: %s → %s', (words, ref) => expect(refOf([said(words)])).toBe(ref));

	it('a message sent names one too; a reply of Claude does not', () => {
		expect(refOf([said('checkout keeps dying on store/wrk1')])).toBe('store/wrk1');
		expect(refOf([reply('store/main works because Postgres is up')])).toBeNull();
	});

	it('the last one named wins, across the stream and within one command', () => {
		expect(refOf([bash('crew dev check store/main'), said('now store/wrk1')])).toBe('store/wrk1');
		expect(refOf([bash('crew dev logs store/main web && crew dev check store/wrk1')])).toBe(
			'store/wrk1',
		);
	});

	it('a Bash command without crew is not about a worktree', () =>
		expect(refOf([bash('echo store/main')])).toBeNull());
});
