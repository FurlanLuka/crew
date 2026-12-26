import { describe, expect, it } from 'bun:test';
import { createClaudeStatusReader, readSignedIn } from './claude-status.js';

describe('readSignedIn', () => {
	it('what claude auth status says; anything unreadable → unknown', () => {
		expect(readSignedIn('{"loggedIn": true, "email": "x@example.com"}')).toBe(true);
		expect(readSignedIn('{"loggedIn": false}')).toBe(false);
		expect(readSignedIn("error: unknown command 'auth'")).toBeNull();
		expect(readSignedIn('{"loggedIn": "yes"}')).toBeNull();
		expect(readSignedIn('')).toBeNull();
	});
});

describe('createClaudeStatusReader', () => {
	it('none found → not installed, and nothing is run', async () => {
		const read = createClaudeStatusReader({
			findClaude: () => null,
			run: () => Promise.reject(new Error('run')),
		});

		expect(await read()).toEqual({ isInstalled: false, isSignedIn: null });
	});

	it('installed while crew runs → found on the next call', async () => {
		let bin: string | null = null;
		const read = createClaudeStatusReader({
			findClaude: () => bin,
			run: () => Promise.resolve('{"loggedIn":true}'),
		});

		await read();
		bin = '/x/claude';

		expect(await read()).toEqual({ isInstalled: true, isSignedIn: true });
	});

	it('it could not be run, or the SDK brings its own → installed, sign-in unknown', async () => {
		const unknown = { isInstalled: true, isSignedIn: null };
		const run = () => Promise.reject(new Error('EACCES'));

		expect(await createClaudeStatusReader({ findClaude: () => '/x/claude', run })()).toEqual(
			unknown,
		);
		expect(await createClaudeStatusReader({ findClaude: () => undefined, run })()).toEqual(unknown);
	});
});
