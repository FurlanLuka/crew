import { describe, expect, it } from 'bun:test';
import {
	CLAUDE_MISSING,
	type Keys,
	missingFor,
	resolvePaths,
	shouldRecordState,
} from './config.js';

const NO_KEYS: Keys = { soniox: null, genui: null, genuiAnnounce: null, anthropic: null };

describe('shouldRecordState', () => {
	it('launched by crew → records', () =>
		expect(shouldRecordState({ VOICEOS_RECORD_STATE: '1', PORT: '4000' })).toBe(true));
	it('manual run, even with a PORT → does not record', () =>
		expect(shouldRecordState({ PORT: '4000' })).toBe(false));
	it('flag set to anything else → does not record', () =>
		expect(shouldRecordState({ VOICEOS_RECORD_STATE: 'yes' })).toBe(false));
});

describe('missingFor', () => {
	it('the genui keys missing → not missing: they are optional', () =>
		expect(
			missingFor({
				keys: { ...NO_KEYS, soniox: 'sk-son' },
				paths: resolvePaths({ HOME: '/h', VOICEOS_KEYS_DIR: '/h/keys' }),
				claudeBin: undefined,
			}),
		).toEqual([]));

	const paths = resolvePaths({ HOME: '/h', VOICEOS_KEYS_DIR: '/h/keys' });

	it('no key, no claude → the Soniox key file and claude', () => {
		expect(missingFor({ keys: { ...NO_KEYS }, paths, claudeBin: null })).toEqual([
			'/h/keys/soniox.key',
			CLAUDE_MISSING,
		]);
	});

	it('the key set while claude is still missing → the key entry clears, the claude entry stays', () => {
		expect(missingFor({ keys: { ...NO_KEYS, soniox: 'sk-son' }, paths, claudeBin: null })).toEqual([
			CLAUDE_MISSING,
		]);
	});

	it('everything there → nothing', () => {
		expect(
			missingFor({
				keys: { ...NO_KEYS, soniox: 'sk-son' },
				paths,
				claudeBin: '/bin/claude',
			}),
		).toEqual([]);
	});

	it("from source (undefined: the SDK's own claude) → claude is not missing", () => {
		expect(
			missingFor({ keys: { ...NO_KEYS, soniox: 'sk-son' }, paths, claudeBin: undefined }),
		).toEqual([]);
	});

	it('claude there, no key → only the key', () => {
		expect(missingFor({ keys: { ...NO_KEYS }, paths, claudeBin: '/bin/claude' })).toEqual([
			'/h/keys/soniox.key',
		]);
	});
});
