// A phone's browser and its push service, for the specs: it takes what crew posts and reads it as a
// browser does. The decryption is WebCrypto's, written from RFC 8291 on its own: sharing web-push.ts's
// derivation would let the same mistake on both sides pass.
import { createECDH, randomBytes } from 'node:crypto';
import type { PushTarget } from './web-push.js';

const utf8 = (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text);

const bytes = (buffer: Uint8Array): Uint8Array<ArrayBuffer> => new Uint8Array(buffer);

const joined = (...parts: Uint8Array[]): Uint8Array<ArrayBuffer> => bytes(Buffer.concat(parts));

const hkdf = async (
	secret: Uint8Array<ArrayBuffer>,
	{
		salt,
		info,
		length,
	}: { salt: Uint8Array<ArrayBuffer>; info: Uint8Array<ArrayBuffer>; length: number },
): Promise<Uint8Array<ArrayBuffer>> =>
	new Uint8Array(
		await crypto.subtle.deriveBits(
			{ name: 'HKDF', hash: 'SHA-256', salt, info },
			await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']),
			length * 8,
		),
	);

export interface Sent {
	endpoint: string;
	headers: Headers;
	body: Uint8Array<ArrayBuffer>;
	redirect: RequestRedirect | undefined;
	signal: AbortSignal | null | undefined;
}

export const fakePhone = (endpoint = 'https://web.push.apple.com/abc') => {
	const keys = createECDH('prime256v1');
	const auth = randomBytes(16);

	keys.generateKeys();

	const publicKey = keys.getPublicKey();
	const target: PushTarget = {
		endpoint,
		p256dh: publicKey.toString('base64url'),
		auth: auth.toString('base64url'),
	};

	const read = async (body: Uint8Array<ArrayBuffer>): Promise<string> => {
		const salt = bytes(body.subarray(0, 16));
		const sender = bytes(body.subarray(21, 21 + (body[20] ?? 0)));
		const sealed = bytes(body.subarray(21 + sender.length));
		const material = await hkdf(bytes(keys.computeSecret(sender)), {
			salt: bytes(auth),
			info: joined(utf8('WebPush: info\0'), publicKey, sender),
			length: 32,
		});
		const key = await hkdf(material, {
			salt,
			info: utf8('Content-Encoding: aes128gcm\0'),
			length: 16,
		});
		const iv = await hkdf(material, { salt, info: utf8('Content-Encoding: nonce\0'), length: 12 });
		const opened = new Uint8Array(
			await crypto.subtle.decrypt(
				{ name: 'AES-GCM', iv },
				await crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['decrypt']),
				sealed,
			),
		);

		if (opened.at(-1) !== 2) {
			throw new Error('not the last record');
		}

		return new TextDecoder().decode(opened.subarray(0, -1));
	};

	return { target, read };
};

// Answers 201 until told otherwise: each `answers` entry is one reply, a status or the network failing.
export const fakePushService = () => {
	const sent: Sent[] = [];
	const answers: (number | 'offline')[] = [];
	let held: Promise<number> | null = null;

	return {
		sent,
		answers,
		// The next message waits until the returned release says what it is answered.
		hold: (): ((status: number) => void) => {
			let release: (status: number) => void = () => undefined;

			held = new Promise((resolve) => {
				release = resolve;
			});

			return release;
		},
		fetch: async (endpoint: string, init: RequestInit): Promise<Response> => {
			sent.push({
				endpoint,
				headers: new Headers(init.headers),
				body: init.body as Uint8Array<ArrayBuffer>,
				redirect: init.redirect,
				signal: init.signal,
			});

			const waited = held;

			held = null;
			const answer = (waited ? await waited : answers.shift()) ?? 201;

			if (answer === 'offline') {
				throw new TypeError('fetch failed');
			}

			return new Response(null, { status: answer });
		},
	};
};
