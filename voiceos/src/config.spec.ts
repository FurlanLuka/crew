import { describe, expect, it } from 'bun:test';
import { resolvePaths, shouldRecordState } from './config.js';

describe('shouldRecordState', () => {
	it('launched by crew → records', () =>
		expect(shouldRecordState({ VOICEOS_RECORD_STATE: '1', PORT: '4000' })).toBe(true));
	it('manual run, even with a PORT → does not record', () =>
		expect(shouldRecordState({ PORT: '4000' })).toBe(false));
	it('flag set to anything else → does not record', () =>
		expect(shouldRecordState({ VOICEOS_RECORD_STATE: 'yes' })).toBe(false));
});

it("the notifications' file → beside the keys, outside what a backup copies", () =>
	expect(resolvePaths({ HOME: '/Users/dev', VOICEOS_KEYS_DIR: '/keys' }).pushFile).toBe(
		'/keys/push.json',
	));
