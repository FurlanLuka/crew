import { describe, expect, it } from 'bun:test';
import type { CrewReply } from './setup/api.js';
import { readDiscordView } from './discord-status.js';

const ran = (code: number, stderr = ''): CrewReply => ({ code, stdout: '', stderr });

describe('readDiscordView', () => {
	it('set up → on; not set up → off', () => {
		expect(readDiscordView({ data: { set_up: true }, reply: ran(0), isLoading: false })).toEqual({
			kind: 'on',
		});
		expect(readDiscordView({ data: { set_up: false }, reply: ran(0), isLoading: false })).toEqual({
			kind: 'off',
		});
	});

	it('no answer yet → loading, never "set up"', () =>
		expect(readDiscordView({ data: null, reply: null, isLoading: true })).toEqual({
			kind: 'loading',
		}));

	it("crew refused → an error with crew's line", () =>
		expect(
			readDiscordView({
				data: null,
				reply: ran(1, 'crew: cannot read discord.json'),
				isLoading: false,
			}),
		).toEqual({ kind: 'error', line: 'crew: cannot read discord.json' }));

	it('an answer with no set_up → an error', () =>
		expect(readDiscordView({ data: null, reply: ran(0), isLoading: false })).toEqual({
			kind: 'error',
			line: 'crew answered something this page cannot read',
		}));
});
