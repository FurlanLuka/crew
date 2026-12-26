import { describe, expect, it } from 'bun:test';
import { toChannelOptions } from './use-discord.js';

const text = (id: string, name: string, isCurrent = false) => ({
	id,
	name,
	kind: 'text' as const,
	is_voice: false,
	is_current: isCurrent,
});

const voice = (isCurrent = false) => ({
	id: 'v1',
	name: 'Standup',
	kind: 'voice' as const,
	is_voice: true,
	is_current: isCurrent,
});

describe('toChannelOptions', () => {
	it('only text channels → only those, the current one chosen', () =>
		expect(toChannelOptions([text('1', 'crew', true), text('2', 'random')])).toEqual({
			options: [
				{ value: '1', label: '#crew' },
				{ value: '2', label: '#random' },
			],
			chosen: '1',
		}));

	it('a voice channel → its chat first, chosen as "voice" so a rename keeps it', () =>
		expect(toChannelOptions([voice(true), text('1', 'crew')])).toEqual({
			options: [
				{ value: 'voice', label: "Standup's chat" },
				{ value: '1', label: '#crew' },
			],
			chosen: 'voice',
		}));

	it('nothing read yet → nothing chosen', () => expect(toChannelOptions([]).chosen).toBe(''));
});
