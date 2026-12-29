import { describe, expect, it } from 'bun:test';
import { createFixtureState } from '../../test/support/state.js';
import { toPayload, toPushText, toTopic } from './push-message.js';
import type { Alert, AlertKind } from './push-track.js';

const REF = 'store-front/main';
const state = createFixtureState({
	names: { 'checkout-api/main': 'Checkout' },
	machine: { id: 'vm1', name: 'Build box', refs: ['vm1:signals/main'] },
});

const alert = (ref: string, kind: AlertKind = 'permission'): Alert => ({
	id: `${kind}:${ref}`,
	ref,
	kind,
});

describe('toPushText', () => {
	it.each([
		['permission', 'store-front/main needs you', 'It wants to use a tool.'],
		['question', 'store-front/main needs you', 'It has a question for you.'],
		['plan', 'store-front/main needs you', 'Its plan is ready for you to approve.'],
		[
			'secret',
			'store-front/main needs you',
			'Another session wants a secret from it. Allow or refuse.',
		],
		['blocked', 'store-front/main needs you', 'A call it tried was blocked.'],
		['reply', 'store-front/main needs you', 'It stopped to ask you something.'],
		['stopped', 'store-front/main needs you', 'Claude stopped with an error. Restart it.'],
		['task', 'store-front/main needs you', "The task can't go on without you."],
		['finished', 'store-front/main finished', 'Open it to read the reply.'],
	] as const)('%s → "%s", "%s"', (kind, title, body) =>
		expect(toPushText(state, [alert(REF, kind)])).toEqual({
			title,
			body,
			path: '/chat/session/store-front/main',
			tag: REF,
			isNeed: kind !== 'finished',
		}),
	);

	it("a named session's task on another machine → its name and number, an address that opens it", () => {
		expect(toPushText(state, [alert('checkout-api/main#4')])?.title).toBe('Checkout#4 needs you');
		expect(toPushText(state, [alert('vm1:signals/main#2')])).toMatchObject({
			title: 'signals/main#2 needs you',
			path: '/chat/session/vm1%3Asignals/main%232',
		});
	});

	it('several at once → one, with their names, opening Home', () =>
		expect(toPushText(state, [alert(REF), alert('checkout-api/main', 'reply')])).toEqual({
			title: '2 sessions need you',
			body: 'store-front/main: It wants to use a tool.\nCheckout: It stopped to ask you something.',
			path: '/chat/home',
			tag: 'several',
			isNeed: true,
		}));

	it('several, with others told of before and still open → counted too, each once', () =>
		expect(
			toPushText(
				state,
				[alert(REF), alert('checkout-api/main')],
				[alert('checkout-api/main', 'blocked'), alert('vm1:signals/main', 'plan')],
			),
		).toMatchObject({
			title: '3 sessions need you',
			body: [
				'store-front/main: It wants to use a tool.',
				'Checkout: It wants to use a tool.',
				'signals/main: Its plan is ready for you to approve.',
			].join('\n'),
		}));

	it('one alone → itself, whatever else is open', () =>
		expect(toPushText(state, [alert(REF)], [alert(REF), alert('checkout-api/main')])?.title).toBe(
			'store-front/main needs you',
		));

	it('some of them only finished → both counted', () => {
		const finished = alert('checkout-api/main', 'finished');

		expect(toPushText(state, [alert(REF), finished])?.title).toBe(
			'1 session needs you, 1 finished',
		);
		expect(toPushText(state, [alert(REF, 'finished'), finished])?.title).toBe(
			'2 sessions finished',
		);
	});

	it('a very long name → cut, the rest of the sentence kept', () => {
		const long = { ...state, names: { [REF]: 'a'.repeat(300) } };
		const title = toPushText(long, [alert(REF)])?.title ?? '';

		expect(title.length).toBeLessThan(100);
		expect(title.endsWith('… needs you')).toBe(true);
	});

	it('more than fit → the first few, the rest counted', () => {
		const refs = ['a/main', 'b/main', 'c/main', 'd/main', 'e/main'];
		const lines = toPushText(
			state,
			refs.map((ref) => alert(ref)),
		)?.body.split('\n');

		expect(lines).toHaveLength(4);
		expect(lines?.at(-1)).toBe('and 2 more');
	});

	it('some only finished → those that wait are named first', () => {
		const finished = ['a/main', 'b/main', 'c/main'].map((ref) => alert(ref, 'finished'));
		const waiting = [alert(REF), alert('checkout-api/main')];
		const body = toPushText(state, finished, waiting)?.body ?? '';

		expect(body).toStartWith('store-front/main: ');
		expect(body).toContain('Checkout: ');
	});

	it('what it asks, then what it was at, each cut by itself', () => {
		const asked = `${'Done. '.repeat(100)}Should I push ${'it and '.repeat(40)}wait?`;
		const lines = toPushText(createFixtureState({ needs: REF, asked }), [
			alert(REF, 'reply'),
		])?.body.split('\n');

		expect(lines?.map((line) => [line.slice(0, 5), line.length, line.at(-1)])).toEqual([
			['Shoul', 180, '…'],
			['Done.', 180, '…'],
		]);
	});

	it('several → what each wants alone, not what it was at', () => {
		const asking = createFixtureState({ needs: REF, asked: 'It is fixed. Should I push it?' });

		expect(
			toPushText(asking, [alert(REF, 'reply'), alert('checkout-api/main')])?.body.split('\n')[0],
		).toBe('store-front/main: Should I push it?');
	});

	it('nothing → nothing', () => expect(toPushText(state, [])).toBeNull());
});

describe('toPayload', () => {
	it('→ the one message every browser takes, its address whole', () => {
		const text = toPushText(state, [alert(REF)]);

		expect(text && JSON.parse(toPayload(text, 'https://mac.tail.ts.net'))).toEqual({
			web_push: 8030,
			notification: {
				title: 'store-front/main needs you',
				body: 'It wants to use a tool.',
				navigate: 'https://mac.tail.ts.net/chat/session/store-front/main',
				tag: REF,
			},
		});
	});
});

describe('toTopic', () => {
	it('→ what a push service takes, the same for a session, without its name', () => {
		expect(toTopic(REF, 'key')).toMatch(/^[A-Za-z0-9_-]{32}$/);
		expect(toTopic(REF, 'key')).toBe(toTopic(REF, 'key'));
		expect(toTopic(REF, 'key')).not.toBe(toTopic(REF, 'other'));
	});
});
