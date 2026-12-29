// One Web Push message: encrypted for the phone's browser alone (RFC 8291, aes128gcm) and signed as
// this crew (RFC 8292, VAPID), then posted to the browser's own push service. Nothing here logs an
// endpoint or a key: either is enough to reach the phone.
import {
	createCipheriv,
	createECDH,
	createPrivateKey,
	createPublicKey,
	generateKeyPairSync,
	hkdfSync,
	randomBytes,
	sign,
} from 'node:crypto';
import { createLogger } from '../log.js';

const log = createLogger('push');

export interface VapidKeys {
	// The uncompressed P-256 point, base64url: what a page subscribes with.
	publicKey: string;
	// PKCS #8, PEM.
	privateKey: string;
}

export interface PushTarget {
	endpoint: string;
	p256dh: string;
	auth: string;
}

export type Urgency = 'normal' | 'high';

export interface PushRequest {
	target: PushTarget;
	body: string;
	// Replaces an undelivered message of the same topic: 32 characters of base64url at most.
	topic: string;
	urgency: Urgency;
	ttlSeconds: number;
}

// gone: the phone let go of the subscription. retry: the service or the network, worth another try.
// refused: this message will never be taken.
export type PushOutcome = 'sent' | 'gone' | 'retry' | 'refused';

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

// Who a push service may contact about these messages: crew's own site, never the developer.
const SUBJECT = 'https://getcrew.sh';
// Apple refuses a signature older than a day, and one renewed more often than hourly.
const JWT_LIFE_MS = 12 * 60 * 60 * 1000;
const JWT_RENEW_MS = JWT_LIFE_MS / 2;
// Refused for its signature, it is made anew this seldom.
const JWT_RESIGN_MS = 60 * 60 * 1000;
const SEND_TIMEOUT_MS = 10_000;
// However long a push service asks to be left alone, it is tried again this often.
const MAX_REST_MS = 60 * 60 * 1000;
const RECORD_SIZE = 4096;
const POINT_BYTES = 65;
const AUTH_BYTES = 16;

const PUSH_HOSTS = [
	/^([a-z0-9-]+\.)*push\.apple\.com$/,
	/^fcm\.googleapis\.com$/,
	/^([a-z0-9-]+\.)*push\.services\.mozilla\.com$/,
	/^([a-z0-9-]+\.)+notify\.windows\.com$/,
];

const fromBase64Url = (text: string): Buffer => Buffer.from(text, 'base64url');

const toPoint = (x: string, y: string): string =>
	Buffer.concat([Buffer.from([4]), fromBase64Url(x), fromBase64Url(y)]).toString('base64url');

export const createVapidKeys = (): VapidKeys => {
	const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
	const { x = '', y = '' } = publicKey.export({ format: 'jwk' });

	return {
		publicKey: toPoint(x, y),
		privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
	};
};

// Read back from a file: a pair that is none would stop the server on its first use.
export const isVapidPair = ({ publicKey, privateKey }: VapidKeys): boolean => {
	try {
		const { x = '', y = '' } = createPublicKey(createPrivateKey(privateKey)).export({
			format: 'jwk',
		});

		return toPoint(x, y) === publicKey;
	} catch {
		return false;
	}
};

// The browser vendors' push services and nothing else: the server posts to what a page gives it.
export const isPushEndpoint = (endpoint: string): boolean => {
	let url: URL;

	try {
		url = new URL(endpoint);
	} catch {
		return false;
	}

	return (
		url.protocol === 'https:' &&
		url.port === '' &&
		url.username === '' &&
		url.password === '' &&
		PUSH_HOSTS.some((host) => host.test(url.hostname))
	);
};

// A point on the curve, not only the right length: one that is not would fail every send.
export const isPushKey = (p256dh: string): boolean => {
	const point = fromBase64Url(p256dh);

	if (point.length !== POINT_BYTES || point[0] !== 4) {
		return false;
	}

	try {
		const probe = createECDH('prime256v1');

		probe.generateKeys();
		probe.computeSecret(point);

		return true;
	} catch {
		return false;
	}
};

export const isPushAuth = (auth: string): boolean => fromBase64Url(auth).length === AUTH_BYTES;

interface EncryptParams {
	text: string;
	p256dh: string;
	auth: string;
	// Fresh for every message; the RFC's own example gives both.
	salt?: Buffer;
	senderPrivateKey?: Buffer;
}

const deriveKey = (secret: Buffer, salt: Buffer, info: Buffer, length: number): Buffer =>
	Buffer.from(hkdfSync('sha256', secret, salt, info, length));

export const encrypt = ({
	text,
	p256dh,
	auth,
	salt = randomBytes(16),
	senderPrivateKey,
}: EncryptParams): Buffer => {
	const receiver = fromBase64Url(p256dh);
	const ecdh = createECDH('prime256v1');

	if (senderPrivateKey) {
		ecdh.setPrivateKey(senderPrivateKey);
	} else {
		ecdh.generateKeys();
	}

	const sender = ecdh.getPublicKey();
	const keyMaterial = deriveKey(
		ecdh.computeSecret(receiver),
		fromBase64Url(auth),
		Buffer.concat([Buffer.from('WebPush: info\0'), receiver, sender]),
		32,
	);
	const key = deriveKey(keyMaterial, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
	const nonce = deriveKey(keyMaterial, salt, Buffer.from('Content-Encoding: nonce\0'), 12);
	const cipher = createCipheriv('aes-128-gcm', key, nonce);
	const size = Buffer.alloc(4);

	size.writeUInt32BE(RECORD_SIZE);

	return Buffer.concat([
		salt,
		size,
		Buffer.from([sender.length]),
		sender,
		// 2 marks the last record, with no padding after it.
		cipher.update(Buffer.concat([Buffer.from(text), Buffer.from([2])])),
		cipher.final(),
		cipher.getAuthTag(),
	]);
};

interface CreatePushSenderParams {
	vapid: VapidKeys;
	fetch?: Fetch;
	now?: () => number;
	timeoutMs?: number;
}

export type SendPush = (request: PushRequest) => Promise<PushOutcome>;

// Its own word for why, as Apple and Google give one; nothing else of the answer is worth the risk.
const readReason = (body: string): string | null =>
	/"(?:reason|status)"\s*:\s*"([A-Za-z_]{1,60})"/.exec(body)?.[1] ?? null;

const describeError = (error: unknown): string => {
	if (!(error instanceof Error)) {
		return 'unknown';
	}

	// Never its message, which may carry the address.
	return 'code' in error && typeof error.code === 'string'
		? `${error.name} ${error.code}`
		: error.name;
};

// Retry-After, in seconds or as a date; 0 with none that can be read.
export const readRest = (header: string | null, now: number): number => {
	const text = header?.trim() ?? '';
	const ms = /^\d+$/.test(text) ? Number(text) * 1000 : Date.parse(text) - now;

	return ms > 0 ? Math.min(ms, MAX_REST_MS) : 0;
};

export const readOutcome = (status: number): PushOutcome => {
	if (status >= 200 && status < 300) {
		return 'sent';
	}

	if (status === 404 || status === 410) {
		return 'gone';
	}

	// 401 and 403 are about the signature, which is made anew within the hour.
	return [401, 403, 429].includes(status) || status >= 500 ? 'retry' : 'refused';
};

export const createPushSender = ({
	vapid,
	fetch: post = fetch,
	now = Date.now,
	timeoutMs = SEND_TIMEOUT_MS,
}: CreatePushSenderParams): SendPush => {
	const privateKey = createPrivateKey(vapid.privateKey);
	const signed = new Map<string, { header: string; at: number }>();
	// Asked to be left alone, by endpoint: a push service may mean one phone, and tells each of them.
	const resting = new Map<string, { at: number; ms: number }>();

	const isResting = (endpoint: string): boolean => {
		const rest = resting.get(endpoint);
		const passed = rest ? now() - rest.at : 0;

		// Below 0 the clock was set back.
		return rest !== undefined && passed >= 0 && passed < rest.ms;
	};

	const authorize = (audience: string): string => {
		const kept = signed.get(audience);

		const age = kept ? now() - kept.at : null;

		// Below 0 the clock was set back, and it runs out later than a push service takes.
		if (kept && age !== null && age >= 0 && age < JWT_RENEW_MS) {
			return kept.header;
		}

		const encode = (part: object) => Buffer.from(JSON.stringify(part)).toString('base64url');
		const claims = {
			aud: audience,
			exp: Math.floor((now() + JWT_LIFE_MS) / 1000),
			sub: SUBJECT,
		};
		const unsigned = `${encode({ typ: 'JWT', alg: 'ES256' })}.${encode(claims)}`;
		const signature = sign('sha256', Buffer.from(unsigned), {
			key: privateKey,
			// A JWT takes the two numbers as they are, never node's DER.
			dsaEncoding: 'ieee-p1363',
		}).toString('base64url');
		const header = `vapid t=${unsigned}.${signature}, k=${vapid.publicKey}`;

		signed.set(audience, { header, at: now() });

		return header;
	};

	return async ({ target, body, topic, urgency, ttlSeconds }) => {
		const { origin: audience, hostname: host } = new URL(target.endpoint);

		if (isResting(target.endpoint)) {
			return 'retry';
		}

		try {
			const response = await post(target.endpoint, {
				method: 'POST',
				headers: {
					authorization: authorize(audience),
					'content-encoding': 'aes128gcm',
					'content-type': 'application/octet-stream',
					ttl: String(ttlSeconds),
					urgency,
					topic,
				},
				body: new Uint8Array(encrypt({ text: body, p256dh: target.p256dh, auth: target.auth })),
				// A push service never redirects, and one that did could send this anywhere.
				redirect: 'manual',
				signal: AbortSignal.timeout(timeoutMs),
			});

			const outcome = readOutcome(response.status);

			// The status is the answer: a body that breaks off or never comes changes nothing.
			if (outcome === 'sent') {
				await response.body?.cancel().catch(() => undefined);
			} else {
				const reason = await response.text().then(readReason, () => null);

				log.warn('the push service refused', { host, status: response.status, reason });
			}

			const rest = readRest(response.headers.get('retry-after'), now());

			if (outcome === 'retry' && rest > 0) {
				resting.set(target.endpoint, { at: now(), ms: rest });
			}

			const age = now() - (signed.get(audience)?.at ?? now());

			if ((response.status === 401 || response.status === 403) && age >= JWT_RESIGN_MS) {
				signed.delete(audience);
			}

			return outcome;
		} catch (error) {
			log.warn('the push service was not reached', { host, error: describeError(error) });

			return 'retry';
		}
	};
};
