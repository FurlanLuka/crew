import { describe, expect, it } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureLog } from '../log.js';
import type { Observation } from '../shared/protocol.js';
import { TaskClaims, describeNotSent, readTaskReply } from './task-claims.js';

configureLog({ quiet: true });

describe('readTaskReply', () => {
	const task = { n: 3, id: 'a1b2c3', title: 'Fix the cart total', run: { id: 'r1' } };

	it.each([
		['the task', { code: 0, stdout: JSON.stringify(task), stderr: '' }, { ok: true, task }],
		[
			"crew's refusal, in its words",
			{ code: 1, stdout: '', stderr: 'Error: task 3 not started: 3 runs, its limit\n' },
			{ ok: false, reason: 'task 3 not started: 3 runs, its limit' },
		],
		[
			'nothing readable',
			{ code: 0, stdout: 'Started store-front/main#3\n', stderr: '' },
			{ ok: false, reason: 'crew answered nothing' },
		],
	])('%s', (_, result, reply) => {
		expect(readTaskReply(result)).toEqual(reply as never);
	});
});

describe('TaskClaims', () => {
	it('a claim crew refuses again mid-session → no words run without one: not those waiting, not the next', async () => {
		const REF = 'store-front/main#3';
		const stopped: string[] = [];
		const emitted: Observation[] = [];
		const claims = new TaskClaims({
			runCrew: async (args) =>
				args[1] === 'start'
					? { code: 1, stdout: '', stderr: 'Error: task 3 not started: 3 runs, its limit\n' }
					: { code: 0, stdout: '', stderr: '' },
			emit: (observation) => void emitted.push(observation),
			registryFile: join(mkdtempSync(join(tmpdir(), 'voiceos-claims-')), 'sessions.json'),
			// The stop is the manager's: until it lands, the worker is still there to send to.
			stopSession: (ref) => void stopped.push(ref),
			releaseRetryMs: [],
		});
		const delivered: string[] = [];
		const send = (text: string) =>
			claims.send(
				REF,
				() => void delivered.push(text),
				() => true,
			);

		claims.opened(REF, { isIdle: true, costTotal: 0 });
		// Two wait behind the claim; a third comes once it is refused.
		await Promise.all([send('first'), send('second')]);
		await send('later');

		expect(stopped).toEqual([REF]);
		expect(delivered).toEqual([]);
		// Shown sent on the page: said not to have reached Claude, once for the refused claim.
		expect(emitted.filter((observation) => observation.type === 'session_notice')).toEqual([
			{ type: 'session_notice', ref: REF, text: describeNotSent(2) },
			{ type: 'session_notice', ref: REF, text: describeNotSent(1) },
		]);
		expect(describeNotSent(2)).toContain('those 2 messages');

		// A new start claims afresh: its words go.
		claims.noteStart(REF, 2);
		claims.opened(REF, { isIdle: false, costTotal: 0 });
		await send('third');

		expect(delivered).toEqual(['third']);
	});
});
