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
		['permission', 'store-front/main needs you', 'It asks for permission.'],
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
			body: 'store-front/main, Checkout',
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
			body: 'store-front/main, Checkout, signals/main',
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

	it('nothing → nothing', () => expect(toPushText(state, [])).toBeNull());
});

describe('toPayload', () => {
	it('→ the one message every browser takes, its address whole', () => {
		const text = toPushText(state, [alert(REF)]);

		expect(text && JSON.parse(toPayload(text, 'https://mac.tail.ts.net'))).toEqual({
			web_push: 8030,
			notification: {
				title: 'store-front/main needs you',
				body: 'It asks for permission.',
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
