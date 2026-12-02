import { describe, expect, it } from 'bun:test';
import { VOICE_OS_CONTEXT } from './voice-context.js';

describe('VOICE_OS_CONTEXT', () => {
	it('sessions write their own spoken lines, with substance, and ask one question per call', () => {
		expect(VOICE_OS_CONTEXT).toContain('<spoken>…</spoken>` as its very first line');
		expect(VOICE_OS_CONTEXT).toContain('any risk or catch they must know');
		expect(VOICE_OS_CONTEXT).toContain('never a bare verdict');
		expect(VOICE_OS_CONTEXT).toContain('<spoken asks>');
		expect(VOICE_OS_CONTEXT).toContain('also give them the major checkpoints');
		expect(VOICE_OS_CONTEXT).toContain('never restate what your previous one said');
		expect(VOICE_OS_CONTEXT).toContain('a tag says only what it adds');
		expect(VOICE_OS_CONTEXT).toContain('never to say you are still waiting');
		expect(VOICE_OS_CONTEXT).toContain('never for routine steps, files or commands');
		expect(VOICE_OS_CONTEXT).toContain('written before your first tool call, skill or file read');
		expect(VOICE_OS_CONTEXT).toContain('as soon as you reach it, before the next tool call');
		expect(VOICE_OS_CONTEXT).toContain('Put one question in each call');
	});

	it('words arriving mid-work → a short tag saying what comes next, before the next tool call', () => {
		expect(VOICE_OS_CONTEXT).toContain(
			'an interruption, a follow-up, an answer, a withdrawn question — open your next message with a short tag saying what you do next, before the next tool call',
		);
	});

	it('logs, debug notes and notes → the crew commands, never file paths', () => {
		expect(VOICE_OS_CONTEXT).toContain('`crew server logs --since=10m`');
		expect(VOICE_OS_CONTEXT).toContain('`crew server debug-notes`');
		expect(VOICE_OS_CONTEXT).toContain('`crew server notes <project>`');
		expect(VOICE_OS_CONTEXT).not.toContain('.crew/voiceos');
	});

	it('no voice wording → no speech-to-text, voice cues, Discord or answering by voice', () => {
		for (const voiceOnly of ['speech-to-text', 'voice cue', 'Discord', 'by voice', 'read aloud']) {
			expect(VOICE_OS_CONTEXT).not.toContain(voiceOnly);
		}
	});
});
