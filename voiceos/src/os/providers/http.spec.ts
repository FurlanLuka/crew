// The two providers asked over HTTP: where a request goes, how it signs in, and what each answer means.
import { describe, expect, it } from 'bun:test';
import { createHaiku } from './haiku.js';
import { createJev, JevError } from './jev.js';

interface Sent {
	url: string;
	headers: Headers;
	body: string;
}

const answering = (response: () => Response) => {
	const sent: Sent[] = [];
	const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
		sent.push({
			url: String(input),
			headers: new Headers(init?.headers),
			body: String(init?.body),
		});

		return response();
	}) as unknown as typeof fetch;

	return { sent, fetchFn };
};

const json =
	(value: unknown, status = 200) =>
	() =>
		Response.json(value, { status });

const JEV_OK = json({
	answers: { action: { choice: 'a', confidence: 1, probabilities: { a: 1 } } },
});
const haikuSays = (text: string) =>
	json({ id: 'm1', type: 'message', role: 'assistant', content: [{ type: 'text', text }] });

const fillWith = (haiku: ReturnType<typeof createHaiku>) =>
	haiku.fill({
		request: 'call Kofi',
		history: [],
		screen: null,
		label: 'Call someone',
		params: { name: { type: 'text' } },
		current: {},
	});

describe('Jev over HTTP', () => {
	it('a question → one signed request, its answers back; the key is read for each', async () => {
		const { sent, fetchFn } = answering(JEV_OK);
		let key = 'first';
		const jev = createJev({ readKey: () => key, fetchFn });

		const answers = await jev.ask('state', {});
		key = 'second';
		await jev.ask('state', {});

		expect(answers.action?.choice).toBe('a');
		expect(sent.map(({ headers }) => headers.get('authorization'))).toEqual([
			'Bearer first',
			'Bearer second',
		]);
		expect(new Set(sent.map(({ url }) => new URL(url).protocol))).toEqual(new Set(['https:']));
	});

	it('no key → named as missing, nothing sent', async () => {
		const { sent, fetchFn } = answering(JEV_OK);

		await expect(createJev({ readKey: () => null, fetchFn }).ask('', {})).rejects.toMatchObject({
			provider: 'Jev',
			problem: 'missing',
		});
		expect(sent).toEqual([]);
	});

	it('a name asked for → its words, as they came', async () => {
		const { sent, fetchFn } = answering(haikuSays('Fix cart totals'));
		const haiku = createHaiku({ readKey: () => 'k', fetchFn });

		expect(await haiku.name?.({ words: 'the cart totals are off', label: 'Add a task' })).toBe(
			'Fix cart totals',
		);
		expect(sent).toHaveLength(1);
		expect(sent[0]?.body).toContain('the cart totals are off');
		expect(sent[0]?.body).toContain('Add a task');
	});

	it.each([401, 403])('%d → the key was refused', async (status) => {
		const { fetchFn } = answering(json({}, status));

		await expect(createJev({ readKey: () => 'k', fetchFn }).ask('', {})).rejects.toMatchObject({
			provider: 'Jev',
			problem: 'refused',
		});
	});

	it('another failure, or no JSON → an error that is not about the key', async () => {
		const down = createJev({ readKey: () => 'k', fetchFn: answering(json({}, 503)).fetchFn });
		const odd = createJev({
			readKey: () => 'k',
			fetchFn: answering(() => new Response('<html>')).fetchFn,
		});

		await expect(down.ask('', {})).rejects.toBeInstanceOf(JevError);
		await expect(odd.ask('', {})).rejects.toBeInstanceOf(SyntaxError);
	});
});

describe('Haiku over HTTP', () => {
	it('an answer → its values, signed with the key', async () => {
		const { sent, fetchFn } = answering(haikuSays('{"name":"Kofi"}'));

		expect(await fillWith(createHaiku({ readKey: () => 'k', fetchFn }))).toEqual({ name: 'Kofi' });
		expect(sent.map(({ headers }) => headers.get('authorization'))).toEqual(['Bearer k']);
	});

	it.each([401, 403])('%d → the key was refused', async (status) => {
		const { fetchFn } = answering(json({ type: 'error', error: { message: 'no' } }, status));

		await expect(fillWith(createHaiku({ readKey: () => 'k', fetchFn }))).rejects.toMatchObject({
			provider: 'Anthropic',
			problem: 'refused',
		});
	});

	it('no key → named as missing, nothing sent', async () => {
		const { sent, fetchFn } = answering(haikuSays('{}'));

		await expect(fillWith(createHaiku({ readKey: () => null, fetchFn }))).rejects.toMatchObject({
			provider: 'Anthropic',
			problem: 'missing',
		});
		expect(sent).toEqual([]);
	});

	it('an answer that is no JSON → an error that does not quote it: it can hold dictated words', async () => {
		const { fetchFn } = answering(haikuSays('the secret plan'));
		const error = await fillWith(createHaiku({ readKey: () => 'k', fetchFn })).catch(String);

		expect(error).toContain('no JSON object');
		expect(error).not.toContain('secret');
	});
});
