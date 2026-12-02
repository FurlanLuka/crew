import { describe, expect, it } from 'bun:test';
import { readShownDraft, readShownText, readSpokenTag, stripSpokenTag } from './spoken-tags.js';

describe('readSpokenTag', () => {
	it('the tag at the top of a message; asks marks a question; empty or still streaming is nothing', () => {
		expect(readSpokenTag('<spoken>Checking the logs, back shortly.</spoken>\n\nWork…')).toEqual({
			text: 'Checking the logs, back shortly.',
			isAsking: false,
		});
		expect(readSpokenTag('  <spoken asks> Push it now? </spoken>')).toEqual({
			text: 'Push it now?',
			isAsking: true,
		});
		expect(readSpokenTag('<spoken asks>What should I research?</spoken asks>\nMore.')).toEqual({
			text: 'What should I research?',
			isAsking: true,
		});
		expect(readSpokenTag('<spoken></spoken>')).toBeNull();
		expect(readSpokenTag('<spoken>Three timeouts in the')).toBeNull();
	});

	it('a line ending in "?" without asks → asking; a question mid-line is not', () => {
		expect(readSpokenTag('<spoken>Done. Should I push it?</spoken>')).toEqual({
			text: 'Done. Should I push it?',
			isAsking: true,
		});
		expect(readSpokenTag('<spoken>Why did it fail? A stale lockfile.</spoken>')).toEqual({
			text: 'Why did it fail? A stale lockfile.',
			isAsking: false,
		});
	});

	it('a tag quoted further down is just text, never said', () =>
		expect(
			readSpokenTag('Open each reply with `<spoken>…</spoken>`, like <spoken>this</spoken>.'),
		).toBeNull());
});

describe('stripping', () => {
	it('a finished message loses only its closed top tag; an unclosed one stays visible', () => {
		expect(stripSpokenTag('<spoken>Done: 3 timeouts.</spoken>\n\n## Details\nThe worker…')).toBe(
			'## Details\nThe worker…',
		);
		expect(stripSpokenTag('<spoken>Done. Details without a close')).toBe(
			'<spoken>Done. Details without a close',
		);
		expect(stripSpokenTag('Use a < b, or <spoken> in prose.')).toBe(
			'Use a < b, or <spoken> in prose.',
		);
	});

});

describe('readShownDraft', () => {
	it('a draft shows its spoken line as it is written, never the markup', () => {
		expect(readShownDraft('<spoken>Three timeouts in')).toBe('Three timeouts in');
		expect(readShownDraft('<spoken asks>Push it n')).toBe('Push it n');
		expect(readShownDraft('<spoken>Done.</spo')).toBe('Done.');
		expect(readShownDraft('<spok')).toBe('');
		expect(readShownDraft('<spoken asks')).toBe('');
		expect(readShownDraft('<spoken>Done.</spoken>\nThe det')).toBe('Done.\n\nThe det');
		expect(readShownDraft('Use a <')).toBe('Use a <');
	});
});

describe('readShownText', () => {
	it('the spoken line is the first line of the message; only the tag goes', () => {
		expect(readShownText('<spoken>Checking the logs, back shortly.</spoken>')).toBe(
			'Checking the logs, back shortly.',
		);
		expect(readShownText('<spoken>Done.</spoken>\nThe details.')).toBe('Done.\n\nThe details.');
		expect(readShownText('<spoken asks>Push it now?</spoken asks>\n\nThe diff.')).toBe(
			'Push it now?\n\nThe diff.',
		);
		expect(readShownText('No tag here.')).toBe('No tag here.');
	});
});
