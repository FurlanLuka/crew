import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
	AUTO_NONE,
	AUTO_TRYING,
	type AutoVoice,
	autoVoiceStep,
	chooseVoice,
	isVoiceOffHere,
	onVoiceChosen,
	VOICE_CHOICE_KEY,
} from './auto-voice.js';

const REFUSED = 'Microphone access was refused.';

type Voice = Parameters<typeof autoVoiceStep>[1];

const walk = (statuses: [Voice['status'], string, Voice['cause']?][]): AutoVoice =>
	statuses.reduce<AutoVoice>(
		(state, [status, message, cause]) =>
			autoVoiceStep(state, { status, message, ...(cause ? { cause } : {}) }),
		AUTO_TRYING,
	);

describe('autoVoiceStep', () => {
	it('started by itself and on → still trying, no hint', () => {
		expect(
			walk([
				['connecting', ''],
				['on', ''],
			]),
		).toEqual({ kind: 'trying', hasStarted: true });
	});

	it('"off" before the server answered → still trying: the start has not reached it yet', () => {
		expect(walk([['off', '']])).toEqual(AUTO_TRYING);
	});

	it('the server could not start it → no hint: a tap would not help, its own sentence shows', () => {
		expect(
			walk([
				['connecting', ''],
				['error', 'Voice is busy.'],
			]),
		).toEqual(AUTO_NONE);
	});

	it('the mic refused after "on": on, the error, off → blocked, the error kept', () => {
		expect(
			walk([
				['on', ''],
				['error', REFUSED, 'mic'],
				['off', ''],
			]),
		).toEqual({
			kind: 'blocked',
			message: REFUSED,
		});
	});

	it('on, then off with no error between → blocked with no sentence', () => {
		expect(
			walk([
				['on', ''],
				['off', ''],
			]),
		).toEqual({ kind: 'blocked', message: '' });
	});

	it('blocked, then on (the developer tapped) → no hint', () => {
		expect(
			walk([
				['error', REFUSED, 'mic'],
				['connecting', ''],
				['on', ''],
			]),
		).toEqual(AUTO_NONE);
	});

	it('nothing started by itself → nothing to say, whatever voice does', () => {
		expect(autoVoiceStep(AUTO_NONE, { status: 'error', message: REFUSED, cause: 'mic' })).toEqual(
			AUTO_NONE,
		);
	});
});

describe('the voice choice', () => {
	const stored = new Map<string, string>();
	const fake = {
		getItem: (key: string) => stored.get(key) ?? null,
		setItem: (key: string, value: string) => void stored.set(key, value),
		removeItem: (key: string) => void stored.delete(key),
	};

	beforeEach(() => {
		stored.clear();
		Object.assign(globalThis, { localStorage: fake });
	});

	afterEach(() => {
		Reflect.deleteProperty(globalThis, 'localStorage');
	});

	it('on by default; off is kept; on again forgets it', () => {
		expect(isVoiceOffHere()).toBe(false);
		chooseVoice(false);
		expect(stored.get(VOICE_CHOICE_KEY)).toBe('off');
		expect(isVoiceOffHere()).toBe(true);
		chooseVoice(true);
		expect(stored.has(VOICE_CHOICE_KEY)).toBe(false);
		expect(isVoiceOffHere()).toBe(false);
	});

	it('storage that throws → on by default, a choice still heard', () => {
		const throwing = () => {
			throw new Error('blocked');
		};

		Object.assign(globalThis, {
			localStorage: { getItem: throwing, setItem: throwing, removeItem: throwing },
		});
		let heard = 0;
		const stop = onVoiceChosen(() => {
			heard += 1;
		});

		expect(isVoiceOffHere()).toBe(false);
		chooseVoice(false);
		stop();
		chooseVoice(true);
		expect(heard).toBe(1);
	});
});
