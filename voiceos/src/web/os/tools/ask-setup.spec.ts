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
		['tell the setup script to skip the migrations', false],
		['set up the signals repo', false],
		['open Setup', false],
	])('“%s” → %p', (text, isAsked) => expect(isOffered(text)).toBe(isAsked));

	it('its words are what comes after, in either spelling', () => {
		const request = 'ask set up to add the signals repo';

		expect(ownTextOf({ action: ask, request, piece: request })).toBe('add the signals repo');
	});
});
