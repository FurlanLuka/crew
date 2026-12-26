import { describe, expect, it } from 'bun:test';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClaudeRunner, createClaudeStatusReader, readSignedIn } from './claude-status.js';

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

	it('asked again while one is running → the same answer, one process', async () => {
		let runs = 0;
		const read = createClaudeStatusReader({
			findClaude: () => '/x/claude',
			run: async () => {
				runs += 1;
				await Bun.sleep(1);

				return '{"loggedIn":true}';
			},
		});

		await Promise.all([read(), read(), read()]);
		expect(runs).toBe(1);

		await read();
		expect(runs).toBe(2);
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

describe('createClaudeRunner', () => {
	it('signed out it exits 1 with its answer on stdout → read; it gets the environment given, no more', async () => {
		const bin = join(mkdtempSync(join(tmpdir(), 'voiceos-claude-')), 'claude');

		writeFileSync(
			bin,
			`#!/bin/sh\necho "{\\"loggedIn\\": false, \\"seen\\": \\"$ONLY$HOME\\"}"\nexit 1\n`,
		);
		chmodSync(bin, 0o755);
		const output = await createClaudeRunner({ ONLY: 'this' })(bin, ['auth', 'status']);

		expect(JSON.parse(output)).toEqual({ loggedIn: false, seen: 'this' });
		expect(readSignedIn(output)).toBe(false);
	});

	it('something it left running holds its output open → given up on, never waited for', async () => {
		const bin = join(mkdtempSync(join(tmpdir(), 'voiceos-claude-')), 'claude');

		writeFileSync(bin, '#!/bin/sh\necho "{}"\nsleep 3 &\n');
		chmodSync(bin, 0o755);
		const started = Date.now();

		await expect(createClaudeRunner({ PATH: process.env.PATH }, 100)(bin, [])).rejects.toThrow(
			'timed out',
		);
		expect(Date.now() - started).toBeLessThan(2_000);
	});
});
