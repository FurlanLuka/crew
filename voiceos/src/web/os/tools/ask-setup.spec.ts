import { describe, expect, it } from 'bun:test';
import { askedFor, ownTextOf } from '../../../os/rules/asked-for.js';
import { ROOT, rootsFor } from './registry.js';

const ask = rootsFor(null).find((root) => root.id === ROOT.askCrew)!;

const isOffered = (text: string): boolean =>
	askedFor({
		candidates: [{ kind: 'action', key: 'root.ask_crew', action: ask } as never],
		text,
		isReworded: false,
		offered: [],
		isTalking: true,
	}).length > 0;

describe('asking Setup, with a session on screen', () => {
	it.each([
		['ask Setup to add the signals repo', true],
		['tell set up to start store-front', true],
		['ask crew to add the signals repo', true],
		['tell crew to start store-front', true],
		['ask the Setup session to add the signals repo', true],
		['tell the crew session to start store-front', false],
		['ask um setup to add the signals repo', true],
		['tell the setup script to skip the migrations', false],
		['set up the signals repo', false],
		['open Setup', false],
	])('“%s” → %p', (text, isAsked) => expect(isOffered(text)).toBe(isAsked));

	it.each(['ask set up to add the signals repo', 'ask the setup session to add the signals repo'])(
		'“%s” → its words are what comes after',
		(request) => {
			expect(ownTextOf({ action: ask, request, piece: request })).toBe('add the signals repo');
		},
	);

	it.each([
		['set up a new session', 'set up a new session'],
		['add the signals repo, ask Setup', 'add the signals repo, ask Setup'],
		['ask Setup', ''],
		['Setup', ''],
		['the set up session', ''],
		['crew', ''],
		['crew please', ''],
		['okay, to the Setup', ''],
		['ask crew please', ''],
		['set up a new one', 'set up a new one'],
		['set that up', 'set that up'],
		['set us up', 'set us up'],
		['set up that', 'set up that'],
	])('a model points at “%s” → its words are “%s”', (piece, words) =>
		expect(ownTextOf({ action: ask, request: `okay, ${piece}, now`, piece })).toBe(words),
	);
});
