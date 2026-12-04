// The chat API's request plumbing: a route's shape, its path matched and decoded, a query and a JSON
// body read against their schemas, and the one failure every step throws (http.ts answers it).
import type { z } from 'zod';
import { serverNameSchema } from '../shared/fields.js';
import type { ApiCaller } from './http.js';
import type { StreamServer } from './event-stream.js';
import type { ApiErrorCode } from './schema.js';

// The largest body is a task's: 20 000 characters of text, up to four bytes each.
const MAX_BODY_BYTES = 128 * 1024;

export class ApiFailure extends Error {
	constructor(
		readonly code: ApiErrorCode,
		message: string,
	) {
		super(message);
	}
}

export type Method = 'GET' | 'POST' | 'DELETE';

export interface RouteContext {
	request: Request;
	params: string[];
	url: URL;
	caller: ApiCaller;
	server?: StreamServer;
}

export interface Route {
	method: Method;
	// Segments after /api/v1; ':' marks a parameter, decoded (a ref's '/' and '#' come encoded).
	pattern: string[];
	run: (context: RouteContext) => Response | Promise<Response>;
}

export type RouteMatch =
	| { kind: 'found'; route: Route; params: string[] }
	| { kind: 'wrong_method'; allow: Method[] }
	| { kind: 'none' };

export const matchRoute = (route: Route, segments: string[]): string[] | null => {
	if (route.pattern.length !== segments.length) {
		return null;
	}

	const params: string[] = [];

	for (const [index, part] of route.pattern.entries()) {
		const segment = segments[index] ?? '';

		if (part.startsWith(':')) {
			params.push(segment);
		} else if (part !== segment) {
			return null;
		}
	}

	return params;
};

// null: a segment that is not valid percent-encoding.
export const decodeSegments = (path: string): string[] | null => {
	try {
		return path === '' ? [] : path.split('/').map((segment) => decodeURIComponent(segment));
	} catch {
		return null;
	}
};

export const readQuery = <T extends z.ZodType>(url: URL, schema: T): z.infer<T> => {
	const parsed = schema.safeParse(Object.fromEntries(url.searchParams));

	if (!parsed.success) {
		throw new ApiFailure('INVALID_QUERY', parsed.error.issues[0]?.message ?? 'invalid query');
	}

	return parsed.data;
};

// Counted as it arrives: a chunked body with no content-length stops at the limit too.
export const readBodyText = async (request: Request): Promise<string> => {
	if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) {
		throw new ApiFailure('BODY_TOO_LARGE', 'body too large');
	}

	const chunks: Uint8Array[] = [];
	let bytes = 0;

	if (request.body) {
		const reader = request.body.getReader();

		for (;;) {
			const { value, done } = await reader.read();

			if (done) {
				break;
			}

			bytes += value.byteLength;

			if (bytes > MAX_BODY_BYTES) {
				await reader.cancel();

				throw new ApiFailure('BODY_TOO_LARGE', 'body too large');
			}

			chunks.push(value);
		}
	}

	return new TextDecoder().decode(Buffer.concat(chunks));
};

export const parseJson = (text: string): { value: unknown } | null => {
	try {
		return { value: JSON.parse(text) };
	} catch {
		// Not JSON: the caller answers for it.
		return null;
	}
};

export const readBody = async <T extends z.ZodType>(
	request: Request,
	schema: T,
): Promise<z.infer<T>> => {
	if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
		throw new ApiFailure('UNSUPPORTED_MEDIA_TYPE', 'expected application/json');
	}

	const json = parseJson(await readBodyText(request));

	if (!json) {
		throw new ApiFailure('INVALID_BODY', 'invalid JSON');
	}

	const parsed = schema.safeParse(json.value);

	if (!parsed.success) {
		throw new ApiFailure('INVALID_BODY', parsed.error.issues[0]?.message ?? 'invalid body');
	}

	return parsed.data;
};

export const readServerName = (raw: string): string => {
	const parsed = serverNameSchema.safeParse(raw);

	if (!parsed.success) {
		throw new ApiFailure('INVALID_QUERY', 'not a server name');
	}

	return parsed.data;
};
