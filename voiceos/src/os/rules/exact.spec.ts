import { describe, expect, it } from 'bun:test';
import { action } from '../test-support.js';
import type { Candidate } from './candidates.js';
import { exactlySaid } from './exact.js';

const candidate = (id: string, words: string[], n: string, paneId = 'p1'): Candidate => ({
	kind: 'action',
	key: `${paneId}.${id}`,
	label: `Close task ${n}`,
	action: action({ id, tool: 'close-now', args: { n }, exact: { words } }),
	paneId,
	resultId: 'r1',
});

const four = candidate('close_now:4', ['close task 4', 'close task four'], '4');
const five = candidate('close_now:5', ['close task 5'], '5');
const plain: Candidate = { ...four, key: 'p1.open', action: action({ id: 'open' }) } as Candidate;
const keyOf = (text: string, candidates = [plain, four, five]) =>
	exactlySaid(candidates, text)?.key ?? null;

describe('exactlySaid', () => {
	it.each([
		'close task 4',
		'Close task four.',
		'Close task #4!',
		'Um, okay, can you please close task 4, thanks',
	])('"%s" → that action', (text) => expect(keyOf(text)).toBe('p1.close_now:4'));

	it.each([
		'close task 40',
		'close task 4 and 5',
		'close task 4 when it is done',
		"don't close task 4",
		'do not close task 4',
		'close task',
		'please',
		'',
	])('"%s" → none', (text) => expect(keyOf(text)).toBeNull());

	it('two actions with the same words → neither, unless they do the same thing', () => {
		const other = candidate('close_now:x', ['close task 4'], '9');
		const same = candidate('close_now:4', ['close task 4'], '4', 'p2');

		expect(keyOf('close task 4', [four, other])).toBeNull();
		expect(keyOf('close task 4', [four, same])).toBe('p1.close_now:4');
	});
});
