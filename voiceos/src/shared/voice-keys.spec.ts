import { describe, expect, it } from 'bun:test';
import { canDictate, canTalk, type VoiceKeyName } from './voice-keys.js';

describe('what the voice keys allow', () => {
	it.each<[string, VoiceKeyName[], boolean, boolean]>([
		['all set → both', [], true, true],
		['only Soniox set → words are written down', ['jev', 'anthropic'], true, false],
		['only Soniox missing → neither', ['soniox'], false, false],
		['none set → neither', ['soniox', 'jev', 'anthropic'], false, false],
	])('%s', (_name, missing, dictate, talk) => {
		expect(canDictate(missing)).toBe(dictate);
		expect(canTalk(missing)).toBe(talk);
	});
});
