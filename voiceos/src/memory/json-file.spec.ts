import { expect, it } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeJsonAtomic } from './json-file.js';

it('a secret file → its mode from the start, over a looser one and a leftover of a crash', () => {
	const dir = mkdtempSync(join(tmpdir(), 'crew-json-'));
	const file = join(dir, 'secret.json');

	writeFileSync(file, '{}', { mode: 0o644 });
	writeFileSync(`${file}.${process.pid}.tmp`, 'half', { mode: 0o644 });
	writeJsonAtomic(file, { a: 1 }, { mode: 0o600 });

	expect(statSync(file).mode & 0o777).toBe(0o600);
	expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ a: 1 });
	expect(readdirSync(dir)).toEqual(['secret.json']);

	writeJsonAtomic(join(dir, 'keys', 'secret.json'), {}, { mode: 0o600 });
	expect(statSync(join(dir, 'keys')).mode & 0o777).toBe(0o700);
});
