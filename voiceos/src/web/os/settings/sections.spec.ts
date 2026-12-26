import { describe, expect, it } from 'bun:test';
import { MACHINES } from '../spec-fixtures.js';
import {
	describeMachines,
	describePhones,
	describeUpdates,
	describeVoice,
	SECTION_IDS,
	SECTIONS,
} from './sections.js';

describe('the settings', () => {
	it('every section has its row', () =>
		expect(SECTIONS.map((section) => section.id)).toEqual([...SECTION_IDS]));

	it('voice → on with all three keys, dictation with Soniox alone, else not set up', () => {
		expect(describeVoice([]).state).toBe('On');
		expect(describeVoice(['jev', 'anthropic']).state).toBe('Dictation only');
		expect(describeVoice(['jev']).state).toBe('Dictation only');
		expect(describeVoice(['soniox']).state).toBe('Not set up');
	});

	it('phones → counted; none, or not known yet → no state', () => {
		expect(describePhones(1).state).toBe('1 device');
		expect(describePhones(0).state).toBeUndefined();
		expect(describePhones(null).state).toBeUndefined();
	});

	it('updates → a state only when there is something to do', () => {
		expect(describeUpdates({ kind: 'available', current: '8.1.0', latest: '8.2.0' })).toMatchObject(
			{
				tone: 'needs',
				state: '8.2.0 is out',
			},
		);
		expect(describeUpdates({ kind: 'restart', installed: '8.2.0' }).state).toBe(
			'Restart to finish',
		);
		expect(describeUpdates({ kind: 'line', text: 'crew is up to date' }).state).toBeUndefined();
		expect(describeUpdates(null).state).toBeUndefined();
	});

	it('machines → named; a state only when one is offline', () => {
		expect(describeMachines(MACHINES).state).toBe('1 offline');
		expect(describeMachines([])).toEqual({ sub: 'This Mac' });
	});
});
