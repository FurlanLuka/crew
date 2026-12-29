import { describe, expect, it } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CrewRunner } from '../crew/adapter.js';
import type { RawMessage } from '../sessions/events.js';
import { createChangelog } from './changelog.js';

const REF = 'store-front/main';

describe('the page had crew run a command', () => {
	it.each([
		['a correction → its sessions hear of it', ['changelog', 'done', REF, '3'], 1],
		['closed as unfinished → the same', ['changelog', 'done', REF, '3', '--unfinished'], 1],
		['only looked at → nothing', ['changelog', 'ls', REF, '--json'], 0],
		['another command → nothing', ['task', 'done', REF], 0],
		["another workstream's → nothing here", ['changelog', 'done', 'store-api/main', '3'], 0],
	])('%s', async (_, argv, times) => {
		let briefs = 0;

		const run: CrewRunner = async (args) => {
			briefs += args[1] === '_brief' ? 1 : 0;

			return { code: 0, stdout: '{}', stderr: '' };
		};

		const changelog = createChangelog({
			voiceDir: mkdtempSync(join(tmpdir(), 'crew-changelog-')),
			home: '/h',
			findClaude: () => null,
			run,
		});

		changelog.recorder.read(REF, {
			type: 'system',
			subtype: 'init',
			session_id: 'c1',
		} as RawMessage);
		await Bun.sleep(1);

		const before = briefs;

		changelog.noteRan(argv);
		await Bun.sleep(1);
		expect(briefs - before).toBe(times);
		await changelog.stop();
	});
});
