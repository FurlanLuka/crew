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

	it("an earlier session's claim refused late → nothing said on the newer session's stream; its own refusal is said, with its words", async () => {
		const REF = 'store-front/main#3';
		const answers: PromiseWithResolvers<{ code: number; stdout: string; stderr: string }>[] = [];
		const emitted: Observation[] = [];
		const refusal = {
			code: 1,
			stdout: '',
			stderr: 'Error: task 3 not started: 3 runs, its limit\n',
		};
		const claims = new TaskClaims({
			runCrew: (args) => {
				if (args[1] !== 'start') {
					return Promise.resolve({ code: 0, stdout: '', stderr: '' });
				}

				const answer = Promise.withResolvers<{ code: number; stdout: string; stderr: string }>();

				answers.push(answer);

				return answer.promise;
			},
			emit: (observation) => void emitted.push(observation),
			registryFile: join(mkdtempSync(join(tmpdir(), 'voiceos-claims-')), 'sessions.json'),
			stopSession: () => undefined,
			releaseRetryMs: [],
		});
		const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
		const notices = () => emitted.filter((observation) => observation.type === 'session_notice');

		// The first session's words wait on a claim; it stops; a second session's words wait on theirs.
		claims.opened(REF, { isIdle: true, costTotal: 0 });
		void claims.send(
			REF,
			() => undefined,
			() => false,
		);
		await tick();
		claims.closed(REF);
		claims.noteStart(REF, 2);
		claims.opened(REF, { isIdle: true, costTotal: 0 });
		void claims.send(
			REF,
			() => undefined,
			() => true,
		);
		await tick();
		answers[0]?.resolve(refusal);
		await tick();
		// The crew calls run in order: the second claim is asked only now.
		await tick();
		answers[1]?.resolve(refusal);
		await tick();

		expect(answers).toHaveLength(2);
		expect(notices()).toEqual([{ type: 'session_notice', ref: REF, text: describeNotSent(1) }]);
		expect(emitted.filter((observation) => observation.type === 'task_start_refused')).toHaveLength(
			1,
		);
	});

	it('a session stopped while its claim was on the way, the claim granted late → the words that waited are said not sent', async () => {
		const REF = 'store-front/main#3';
		const answer = Promise.withResolvers<{ code: number; stdout: string; stderr: string }>();
		const emitted: Observation[] = [];
		const delivered: string[] = [];
		const claims = new TaskClaims({
			runCrew: (args) =>
				args[1] === 'start' ? answer.promise : Promise.resolve({ code: 0, stdout: '', stderr: '' }),
			emit: (observation) => void emitted.push(observation),
			registryFile: join(mkdtempSync(join(tmpdir(), 'voiceos-claims-')), 'sessions.json'),
			stopSession: () => undefined,
			releaseRetryMs: [],
		});
		const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

		claims.opened(REF, { isIdle: true, costTotal: 0 });
		void claims.send(
			REF,
			() => void delivered.push('one'),
			() => false,
		);
		void claims.send(
			REF,
			() => void delivered.push('two'),
			() => false,
		);
		await tick();
		claims.closed(REF);
		answer.resolve({ code: 0, stdout: JSON.stringify({ n: 3, run: { id: 'r1' } }), stderr: '' });
		await tick();

		expect(delivered).toEqual([]);
		expect(emitted.filter((observation) => observation.type === 'session_notice')).toEqual([
			{ type: 'session_notice', ref: REF, text: describeNotSent(2) },
		]);
	});
});
