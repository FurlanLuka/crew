import { describe, expect, it } from 'bun:test';
import { foldShown, NOTHING_SHOWN } from './checks-shown.js';

type Look = Omit<Parameters<typeof foldShown>[0], 'shown'>;

const HELD: Look = { hasJob: true, isHeld: true, isCrewWorking: false, isCrewRead: true };

// Whether the card has closed after the last of these looks.
const isGoneAfter = (looks: Look[]): boolean => {
	let shown = NOTHING_SHOWN;
	let isGone = false;

	for (const look of looks) {
		({ next: shown, isGone } = foldShown({ shown, ...look }));
	}

	return isGone;
};

describe('foldShown', () => {
	it.each<[string, Look[], boolean]>([
		['opened with nothing to show yet', [{ ...HELD, hasJob: false }], false],
		['on crew’s list', [HELD], false],
		['not added yet', [{ ...HELD, isHeld: false }], false],
		['the list not read again', [HELD, { ...HELD, isHeld: null }], false],
		['removed by someone else', [HELD, { ...HELD, isHeld: false }], true],
		[
			'gone from the list while Setup works, as one it makes again',
			[HELD, { ...HELD, isHeld: false, isCrewWorking: true }],
			false,
		],
		['removed by Setup', [HELD, { ...HELD, hasJob: false }], true],
		[
			'Setup’s session not read, after a reconnect',
			[HELD, { ...HELD, hasJob: false, isCrewRead: false }],
			false,
		],
		[
			'removed, then another begun',
			[HELD, { ...HELD, hasJob: false }, { ...HELD, isHeld: false }],
			false,
		],
	])('%s → gone: %p', (_, looks, isGone) => expect(isGoneAfter(looks)).toBe(isGone));
});
