import { describe, expect, it } from 'bun:test';
import { GENUI_DEFAULT_URL, readGenuiUrl, toBrowserConfig } from './link.js';

describe('readGenuiUrl', () => {
	it('nothing set → the hosted server', () => expect(readGenuiUrl({})).toBe(GENUI_DEFAULT_URL));
	it('VOICEOS_GENUI_URL → it, without a trailing slash', () =>
		expect(readGenuiUrl({ VOICEOS_GENUI_URL: 'http://127.0.0.1:4200/' })).toBe(
			'http://127.0.0.1:4200',
		));
	it('VOICEOS_GENUI_URL blank → the hosted server', () =>
		expect(readGenuiUrl({ VOICEOS_GENUI_URL: '  ' })).toBe(GENUI_DEFAULT_URL));
});

describe('toBrowserConfig', () => {
	it('a browser key → the URL and the key', () =>
		expect(toBrowserConfig({ genui: 'gk-test' }, 'https://gen.example')).toEqual({
			url: 'https://gen.example',
			token: 'gk-test',
		}));
	it('no browser key → null', () =>
		expect(toBrowserConfig({ genui: null }, 'https://gen.example')).toBeNull());
});

describe('toBrowserConfig with simulated speech', () => {
	it('VOICEOS_DEBUG_SPEECH on → the page may send words without a microphone', () =>
		expect(toBrowserConfig({ genui: 'gk-test' }, 'https://gen.example', true)).toEqual({
			url: 'https://gen.example',
			token: 'gk-test',
			canSimulate: true,
		}));
});
