// Voice turns on by itself when the tab opens, unless the developer turned it off in this browser.
// The choice is the voice button's alone (a dictation's mic never stores one). A browser that keeps
// the mic shut without a tap (iOS Safari, a denied permission) gets one line saying to tap it: the
// start is tried once per visit, never again in a loop.
import type { ClientSnapshot } from './workspace/session-client.js';

export const VOICE_CHOICE_KEY = 'voiceos.os.voice';

type Voice = ClientSnapshot['voice'];

// Storage can be missing or throw (a private window, blocked site data): voice then starts as default.
export const isVoiceOffHere = (): boolean => {
	try {
		return localStorage.getItem(VOICE_CHOICE_KEY) === 'off';
	} catch {
		return false;
	}
};

const listeners = new Set<() => void>();

// The voice button's click: off is remembered, on forgets it. Either way the developer has the mic
// in hand now, so a hint about a blocked start has had its answer.
export const chooseVoice = (on: boolean): void => {
	try {
		if (on) {
			localStorage.removeItem(VOICE_CHOICE_KEY);
		} else {
			localStorage.setItem(VOICE_CHOICE_KEY, 'off');
		}
	} catch {
		// Not remembered: the next visit starts voice again, the default.
	}

	for (const listener of listeners) {
		listener();
	}
};

export const onVoiceChosen = (listener: () => void): (() => void) => {
	listeners.add(listener);

	return () => {
		listeners.delete(listener);
	};
};

// none: nothing started by itself, or the developer has since chosen. trying: started by itself,
// still to settle (hasStarted once the server moved off "off"). blocked: it never got the mic.
export type AutoVoice =
	| { kind: 'none' }
	| { kind: 'trying'; hasStarted: boolean }
	| { kind: 'blocked'; message: string };

export const AUTO_NONE: AutoVoice = { kind: 'none' };

export const AUTO_TRYING: AutoVoice = { kind: 'trying', hasStarted: false };

// The next state as voice's status moves. Only this browser's mic is a tap's to fix: what crew's server
// says (a refused key, the voice service down) is shown as it is. Voice on after a block is the
// developer's own start: the line goes.
export const autoVoiceStep = (state: AutoVoice, { status, message, cause }: Voice): AutoVoice => {
	switch (state.kind) {
		case 'none':
			return state;
		case 'blocked':
			return status === 'on' ? AUTO_NONE : state;
		case 'trying':
			if (status === 'error') {
				return cause === 'mic' ? { kind: 'blocked', message } : AUTO_NONE;
			}

			if (status === 'off') {
				return state.hasStarted ? { kind: 'blocked', message: '' } : state;
			}

			return state.hasStarted ? state : { kind: 'trying', hasStarted: true };
	}
};
