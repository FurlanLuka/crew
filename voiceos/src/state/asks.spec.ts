import { describe, expect, it } from 'bun:test';
import { permissionAsk, REF, run, runningSession } from '../../test/support/reduce.js';

describe('asks', () => {
	it('a permission opened → the session is blocked; denied → the SDK hears the deny, it runs again', () => {
		const opened = run([{ type: 'ask_opened', ask: permissionAsk('a1') }], {
			start: runningSession(),
		});

		expect(opened.state.sessions[REF]?.status).toBe('blocked');
		expect(opened.effects).toEqual([]);

		const answered = run([{ type: 'answer_permission', askId: 'a1', decision: 'deny' }], {
			start: opened.state,
		});

		expect(answered.state.asks).toEqual([]);
		expect(answered.state.sessions[REF]?.status).toBe('running');
		expect(answered.effects).toEqual([
			{
				type: 'resolve_ask',
				ref: REF,
				askId: 'a1',
				result: { behavior: 'deny', message: 'The user declined this.' },
			},
		]);
	});

	it('auto mode blocked a call → a denial on the page, with nothing else to do', () => {
		const denied = run([{ type: 'denied', ref: REF, toolName: 'Bash', summary: 'rm -rf dist' }], {
			start: runningSession(),
		});

		expect(denied.state.denials).toMatchObject([{ ref: REF, summary: 'rm -rf dist' }]);
		expect(denied.effects).toEqual([]);
	});

	it('words typed while a permission waits → they answer it, as a deny carrying them', () => {
		const opened = run([{ type: 'ask_opened', ask: permissionAsk('a1') }], {
			start: runningSession(),
		}).state;
		const typed = run([{ type: 'send', ref: REF, text: 'no, push to staging' }], {
			start: opened,
		});

		expect(typed.effects).toEqual([
			{
				type: 'resolve_ask',
				ref: REF,
				askId: 'a1',
				result: { behavior: 'deny', message: 'no, push to staging' },
			},
		]);
	});
});
