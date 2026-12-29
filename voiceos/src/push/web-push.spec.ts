import { describe, expect, it } from 'bun:test';
import { createPublicKey, verify } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configureLog } from '../log.js';
import { fakePhone, fakePushService } from './test-support.js';
import {
	createPushSender,
	createVapidKeys,
	encrypt,
	isPushAuth,
	isPushEndpoint,
	isPushKey,
	type PushRequest,
	readRest,
} from './web-push.js';

const vapid = createVapidKeys();

const setup = () => {
	const phone = fakePhone();
	const service = fakePushService();
	const time = { now: 1_800_000_000_000 };
	const send = createPushSender({ vapid, fetch: service.fetch, now: () => time.now });
	const request: PushRequest = {
		target: phone.target,
		body: '{"web_push":8030}',
		topic: 'topic',
		urgency: 'high',
		ttlSeconds: 60,
	};

	return { phone, service, send, request, time };
};

const readJwt = (header: string) => {
	const [, jwt = '', key = ''] = header.match(/^vapid t=([^,]+), k=(\S+)$/) ?? [];
	const [head = '', claims = '', signature = ''] = jwt.split('.');
	const parse = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString());

	return {
		key,
		signed: `${head}.${claims}`,
		head: parse(head),
		claims: parse(claims),
		signature: Buffer.from(signature, 'base64url'),
	};
};

describe('encrypt', () => {
	it("the RFC 8291 example → the RFC's own bytes", () =>
		expect(
			encrypt({
				text: 'When I grow up, I want to be a watermelon',
				p256dh:
					'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
				auth: 'BTBZMqHH6r4Tts7J_aSIgg',
				salt: Buffer.from('DGv6ra1nlYgDCS1FRnbzlw', 'base64url'),
				senderPrivateKey: Buffer.from('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', 'base64url'),
			}).toString('base64url'),
		).toBe(
			'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
		));

	it('two messages alike → nothing alike on the wire, both read by the phone', async () => {
		const { phone } = setup();
		const [first, second] = [1, 2].map(() => encrypt({ text: 'héllo', ...phone.target }));

		expect(first?.equals(second ?? Buffer.alloc(0))).toBe(false);
		expect(await phone.read(new Uint8Array(first ?? []))).toBe('héllo');
		expect(await phone.read(new Uint8Array(second ?? []))).toBe('héllo');
	});
});

describe('createPushSender', () => {
	it('a message → what a push service asks for, readable by that phone alone', async () => {
		const { phone, service, send, request } = setup();

		expect(await send(request)).toBe('sent');

		const [sent] = service.sent;

		expect(sent?.endpoint).toBe(phone.target.endpoint);
		expect(sent?.redirect).toBe('manual');
		expect(Object.fromEntries(sent?.headers ?? [])).toMatchObject({
			'content-encoding': 'aes128gcm',
			ttl: '60',
			urgency: 'high',
			topic: 'topic',
		});
		expect(await phone.read(sent?.body ?? new Uint8Array())).toBe(request.body);
		await expect(fakePhone().read(sent?.body ?? new Uint8Array())).rejects.toThrow();
	});

	it('its signature → ES256 as a JWT writes it, for that service, under a day, naming nobody', async () => {
		const { service, send, request, time } = setup();

		await send(request);

		const jwt = readJwt(service.sent[0]?.headers.get('authorization') ?? '');
		const point = Buffer.from(vapid.publicKey, 'base64url');
		const publicKey = createPublicKey({
			format: 'jwk',
			key: {
				kty: 'EC',
				crv: 'P-256',
				x: point.subarray(1, 33).toString('base64url'),
				y: point.subarray(33).toString('base64url'),
			},
		});

		expect(jwt.key).toBe(vapid.publicKey);
		expect(jwt.head).toEqual({ typ: 'JWT', alg: 'ES256' });
		expect(jwt.claims).toEqual({
			aud: 'https://web.push.apple.com',
			exp: time.now / 1000 + 12 * 60 * 60,
			sub: 'https://getcrew.sh',
		});
		// Raw, not DER.
		expect(jwt.signature).toHaveLength(64);
		expect(
			verify(
				'sha256',
				Buffer.from(jwt.signed),
				{ key: publicKey, dsaEncoding: 'ieee-p1363' },
				jwt.signature,
			),
		).toBe(true);
	});

	it('sent again → the same signature for hours, then a new one before it runs out', async () => {
		const { service, send, request, time } = setup();

		const headerOf = async () => {
			await send(request);

			return service.sent.at(-1)?.headers.get('authorization');
		};

		const first = await headerOf();

		time.now += 5 * 60 * 60 * 1000;
		expect(await headerOf()).toBe(first);
		time.now += 2 * 60 * 60 * 1000;
		expect(await headerOf()).not.toBe(first);
	});

	it('refused for its signature, or the clock set back → a new one', async () => {
		const { service, send, request, time } = setup();

		const headerOf = async () => {
			await send(request);

			return service.sent.at(-1)?.headers.get('authorization');
		};

		const first = await headerOf();

		service.answers.push(403);
		expect(await headerOf()).toBe(first);
		// Apple refuses one renewed more often than hourly.
		expect(await headerOf()).toBe(first);
		time.now += 61 * 60 * 1000;
		service.answers.push(403);
		expect(await headerOf()).toBe(first);
		const second = await headerOf();

		expect(second).not.toBe(first);
		time.now -= 60 * 60 * 1000;
		expect(await headerOf()).not.toBe(second);
	});

	it.each([
		[201, 'sent'],
		[404, 'gone'],
		[410, 'gone'],
		[429, 'retry'],
		[503, 'retry'],
		['offline', 'retry'],
		[400, 'refused'],
		[403, 'retry'],
		[302, 'refused'],
	] as const)('the service answers %s → %s', async (answer, outcome) => {
		const { service, send, request } = setup();

		service.answers.push(answer);

		expect(await send(request)).toBe(outcome);
	});
});

describe('a push service that holds things up', () => {
	it('never answers → given up on, to be tried again', async () => {
		const { request } = setup();
		const send = createPushSender({
			vapid,
			timeoutMs: 5,
			fetch: (_url, { signal }) =>
				new Promise((_resolve, reject) => {
					signal?.addEventListener('abort', () => reject(signal.reason));
				}),
		});

		expect(await send(request)).toBe('retry');
	});

	it('asks to be left alone → nothing is posted there until then; another phone is not held up', async () => {
		const { request, time } = setup();
		const posted: string[] = [];
		const send = createPushSender({
			vapid,
			now: () => time.now,
			fetch: async (url) => {
				posted.push(url);

				return new Response(null, { status: 429, headers: { 'retry-after': '600' } });
			},
		});
		const other = { ...request, target: fakePhone('https://web.push.apple.com/other').target };

		expect(await send(request)).toBe('retry');
		expect(await send(request)).toBe('retry');
		expect(posted).toHaveLength(1);
		await send(other);
		expect(posted).toHaveLength(2);

		time.now += 600_000;
		await send(request);
		expect(posted).toHaveLength(3);
	});

	it('two on their way at once, one failing without a word → still left alone', async () => {
		const { request } = setup();
		const answers = [
			Promise.withResolvers<Response>(),
			Promise.withResolvers<Response>(),
			Promise.withResolvers<Response>(),
		];
		let posts = 0;
		const send = createPushSender({
			vapid,
			fetch: () => answers[posts++]!.promise,
		});
		const both = [send(request), send(request)];

		answers[0]!.resolve(new Response(null, { status: 429, headers: { 'retry-after': '600' } }));
		await both[0];
		answers[1]!.resolve(new Response(null, { status: 503 }));
		await both[1];
		expect(await send(request)).toBe('retry');
		expect(posts).toBe(2);
	});

	it.each([
		[null, 0],
		['', 0],
		['soon', 0],
		['120', 120_000],
		['999999', 3_600_000],
		['Fri, 15 Jan 2027 08:05:00 GMT', 300_000],
		['Fri, 15 Jan 2027 07:00:00 GMT', 0],
	])('Retry-After %p → %d ms', (header, ms) =>
		expect(readRest(header, Date.parse('Fri, 15 Jan 2027 08:00:00 GMT'))).toBe(ms),
	);
});

describe('what the log says of a failure', () => {
	const linesOf = async (act: () => Promise<unknown>): Promise<string> => {
		const dir = mkdtempSync(join(tmpdir(), 'crew-push-log-'));
		const file = join(dir, 'log');

		try {
			configureLog({ file, quiet: true });
			await act();

			return existsSync(file) ? readFileSync(file, 'utf8') : '';
		} finally {
			configureLog({ quiet: true });
			rmSync(dir, { recursive: true, force: true });
		}
	};

	it('refused or not reached → the service, why, and nothing that reaches the phone', async () => {
		const { service, send, request } = setup();

		service.answers.push(403, 'offline');
		const lines = await linesOf(async () => {
			await send(request);
			await send(request);
		});

		expect(lines).toContain('"host":"web.push.apple.com","status":403');
		expect(lines).toContain('"error":"TypeError"');

		for (const secret of [request.target.endpoint, request.target.auth, request.target.p256dh]) {
			expect(lines).not.toContain(secret);
		}
	});

	it("the service's own word for it → kept, when it is one word", async () => {
		const answer = (body: string) =>
			linesOf(() =>
				createPushSender({ vapid, fetch: async () => new Response(body, { status: 400 }) })(
					setup().request,
				),
			);

		expect(await answer('{"reason":"BadJwtToken"}')).toContain('"reason":"BadJwtToken"');
		expect(await answer('{"reason":"see https://x/abc"}')).toContain('"reason":null');
	});

	it.each([
		[201, 'sent'],
		[410, 'gone'],
	] as const)('an answer of %d that breaks off → still %s', async (status, outcome) => {
		const broken = new ReadableStream({
			start: (controller) => controller.error(new Error('reset')),
		});
		const send = createPushSender({
			vapid,
			fetch: async () => new Response(broken, { status }),
		});

		expect(await send(setup().request)).toBe(outcome);
	});

	it('sent → nothing', async () => {
		const { send, request } = setup();

		expect(await linesOf(() => send(request))).toBe('');
	});
});

describe('isPushEndpoint', () => {
	it.each([
		['https://web.push.apple.com/QGx', true],
		['https://fcm.googleapis.com/fcm/send/a:b', true],
		['https://updates.push.services.mozilla.com/wpush/v2/x', true],
		['https://wns2-par02p.notify.windows.com/w/?token=x', true],
		['http://web.push.apple.com/QGx', false],
		['https://web.push.apple.com:8443/QGx', false],
		['https://user:pass@web.push.apple.com/QGx', false],
		['https://push.apple.com.evil.example/QGx', false],
		['https://evilpush.apple.com/QGx', false],
		['https://localhost/x', false],
		['https://169.254.169.254/latest', false],
		['not a url', false],
	])('%s → %s', (endpoint, expected) => expect(isPushEndpoint(endpoint)).toBe(expected));
});

describe('isPushKey, isPushAuth', () => {
	const { target } = fakePhone();
	const offCurve = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString('base64url');

	it.each([
		['a browser’s', target.p256dh, true],
		['short', target.p256dh.slice(0, 40), false],
		['no point of the curve', offCurve, false],
		['empty', '', false],
	])('a key, %s → %s', (_name, key, expected) => expect(isPushKey(key)).toBe(expected));

	it('an auth secret → 16 bytes', () => {
		expect(isPushAuth(target.auth)).toBe(true);
		expect(isPushAuth('AAAA')).toBe(false);
	});
});
