import { describe, expect, it } from 'bun:test';
import { readWorkMark } from '../shared/work-marks.js';
import { CHANGELOG_CONTEXT, VOICE_OS_CONTEXT, chatContextFor } from './voice-context.js';

describe('VOICE_OS_CONTEXT', () => {
	it('sessions write their own spoken lines, with substance, and ask one question per call', () => {
		expect(VOICE_OS_CONTEXT).toContain(
			'Start every message meant for the developer with `<spoken>…</spoken>` on its first line',
		);
		expect(VOICE_OS_CONTEXT).toContain('any risk or catch they must know');
		expect(VOICE_OS_CONTEXT).toContain('Say what happened, not just "Done"');
		expect(VOICE_OS_CONTEXT).toContain('<spoken asks>');
		expect(VOICE_OS_CONTEXT).toContain(
			'At major checkpoints, add a short tag as soon as you reach one, before the next tool call',
		);
		expect(VOICE_OS_CONTEXT).toContain('Each tag says something new');
		expect(VOICE_OS_CONTEXT).toContain(
			'adds nothing to what you already said, say so in a few words',
		);
		expect(VOICE_OS_CONTEXT).toContain('never to say you are still waiting');
		expect(VOICE_OS_CONTEXT).toContain('never for routine steps, files or commands');
		expect(VOICE_OS_CONTEXT).toContain('before your first tool call, skill or file read');
		expect(VOICE_OS_CONTEXT).toContain('Put one question in each call');
	});

	it('words arriving mid-work → a short tag saying what comes next, before the next tool call', () => {
		expect(VOICE_OS_CONTEXT).toContain(
			"(an interruption, a follow-up, an answer, a withdrawn question), start your next message with a short tag saying what you'll do next, before the next tool call",
		);
	});

	it('the written reply → nothing under a spoken line that answers, else only what it left out', () => {
		expect(VOICE_OS_CONTEXT).toContain('When the spoken line fully answers them');
		expect(VOICE_OS_CONTEXT).toContain('stop there and write nothing under it');
		expect(VOICE_OS_CONTEXT).toContain('Start with what the spoken line left out');
		expect(VOICE_OS_CONTEXT).toContain('Most replies fit in under 150 words');
		expect(VOICE_OS_CONTEXT).toContain('state only what you checked');
		expect(VOICE_OS_CONTEXT).toContain('<example>');
	});

	it('logs and debug notes → the crew commands, never file paths', () => {
		expect(VOICE_OS_CONTEXT).toContain('`crew server logs --since=10m`');
		expect(VOICE_OS_CONTEXT).toContain('`crew server debug-notes`');
		expect(VOICE_OS_CONTEXT).not.toContain('.crew/voiceos');
	});

	it('no voice wording → no speech-to-text, voice cues, Discord or answering by voice', () => {
		for (const voiceOnly of ['speech-to-text', 'voice cue', 'Discord', 'by voice', 'read aloud']) {
			expect(VOICE_OS_CONTEXT).not.toContain(voiceOnly);
		}
	});
});

describe('the changelog section', () => {
	it.each([
		['store-front/main', true],
		['store-front/main#3', true],
		['setup', false],
		['chat/0a1b2c', false],
	])('%s → told of the changelog: %s', (ref, isTold) => {
		expect(chatContextFor(ref).includes(CHANGELOG_CONTEXT)).toBe(isTold);
	});

	it('every mark it teaches is one crew reads', () => {
		const taught = [...CHANGELOG_CONTEXT.matchAll(/`(<work [^`]+)`/g)].map(
			(match) => match[1] ?? '',
		);

		expect(taught.map((mark) => readWorkMark(mark)?.is)).toEqual(['same', 'new', 'back', 'aside']);
	});
});
