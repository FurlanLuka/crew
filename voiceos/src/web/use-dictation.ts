// This tab's dictation: the mic button starts it, Done ends it and its words come back into the box
// (dictation_kept), Discard throws it away. The mic opens per dictation and is let go after it, so the
// browser's recording light is on only while words are taken.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ClientMessage, State } from '../shared/protocol.js';
import { Mic } from './audio.js';
import { clientLog } from './client-log.js';
import { canDictate } from './keys.js';
import type { MicStatus } from './types.js';

// Discard asks once more: a misclick must not throw away a long dictation.
const DISCARD_CONFIRM_MS = 3000;
// After Done the live words stay on screen until the server's final ones replace them; a server
// that never answers lets go after this.
const SETTLE_MAX_MS = 10_000;

interface UseDictationParams {
	state: State;
	isConnected: boolean;
	send: (message: ClientMessage) => void;
	sendBinary: (chunk: ArrayBuffer) => void;
}

export const useDictation = ({ state, isConnected, send, sendBinary }: UseDictationParams) => {
	const micRef = useRef<Mic | null>(null);
	// Set synchronously on press and Done: a Done while the mic is still opening must not be lost.
	const isPressedRef = useRef(false);
	const [micStatus, setMicStatus] = useState<MicStatus>('idle');
	const [startedAt, setStartedAt] = useState<number | null>(null);
	// Done was pressed: the words heard so far stay until the final ones come back.
	const [isSettling, setIsSettling] = useState(false);
	const [isDiscardArmed, setIsDiscardArmed] = useState(false);
	const isDictating = startedAt !== null;
	const isAvailable = canDictate(state);
	const hasLiveWords = Boolean(state.transcript?.text);

	const letGo = useCallback(() => {
		micRef.current?.close();
		micRef.current = null;
	}, []);

	// Leaving Voice OS lets go of the device: the browser's recording light goes out.
	useEffect(() => letGo, [letGo]);

	const start = useCallback(async () => {
		// The previous dictation's tail still streams: its words are on their way.
		if (isPressedRef.current || micRef.current) {
			clientLog('info', 'mic', 'press ignored', { reason: 'a dictation is under way' });

			return;
		}

		isPressedRef.current = true;
		setIsSettling(false);
		// The mic opens first, in this same turn: iOS asks for it and starts its audio only inside the
		// gesture, and anything awaited before it would end the gesture.
		const microphone = new Mic({
			onAudio: sendBinary,
			onStop: () => {
				send({ type: 'ptt_stop' });
				letGo();
			},
		});
		micRef.current = microphone;
		const opening = microphone.ensure();
		microphone.wake();
		const sampleRate = await opening.catch(() => null);

		// Discarded while opening, and maybe a new dictation since: that one owns the mic now.
		if (micRef.current !== microphone) {
			microphone.close();

			return;
		}

		// Done before the mic opened: nothing was started, nothing to stop.
		if (!isPressedRef.current) {
			clientLog('info', 'mic', 'released before the mic opened');
			letGo();

			return;
		}

		if (sampleRate === null) {
			isPressedRef.current = false;
			letGo();
			clientLog('warn', 'mic', 'mic denied');
			setMicStatus('denied');

			return;
		}

		microphone.press(() => send({ type: 'ptt_start', sampleRate }), { withPreRoll: false });
		setMicStatus('live');
		setStartedAt(Date.now());
	}, [send, sendBinary, letGo]);

	const stop = useCallback(() => {
		if (!isPressedRef.current) {
			return;
		}

		isPressedRef.current = false;
		setStartedAt(null);
		setIsDiscardArmed(false);
		setMicStatus('idle');
		setIsSettling(true);
		// A touch's release is the gesture iOS counts: a device still suspended starts here.
		micRef.current?.wake();
		// The tail keeps streaming briefly; the mic sends ptt_stop when it is done.
		micRef.current?.release();
	}, []);

	const discard = useCallback(() => {
		// Words already heard: one more click, so a slip of the mouse loses nothing.
		if (hasLiveWords && !isDiscardArmed) {
			setIsDiscardArmed(true);

			return;
		}

		isPressedRef.current = false;
		send({ type: 'ptt_cancel' });
		letGo();
		setStartedAt(null);
		setIsDiscardArmed(false);
		setIsSettling(false);
		setMicStatus('idle');
	}, [hasLiveWords, isDiscardArmed, send, letGo]);

	useEffect(() => {
		if (!isDiscardArmed) {
			return;
		}

		const timer = setTimeout(() => setIsDiscardArmed(false), DISCARD_CONFIRM_MS);

		return () => clearTimeout(timer);
	}, [isDiscardArmed]);

	// The server clears the live words just before it sends the final ones.
	useEffect(() => {
		if (!isSettling) {
			return;
		}

		if (!hasLiveWords) {
			setIsSettling(false);

			return;
		}

		const timer = setTimeout(() => setIsSettling(false), SETTLE_MAX_MS);

		return () => clearTimeout(timer);
	}, [isSettling, hasLiveWords]);

	// A tab that drops loses its dictation on the server: this page only has to stop recording.
	useEffect(() => {
		if (!isConnected && (isDictating || micRef.current)) {
			isPressedRef.current = false;
			letGo();
			setStartedAt(null);
			setIsSettling(false);
			setMicStatus('idle');
		}
	}, [isConnected, isDictating, letGo]);

	return {
		isAvailable,
		micStatus,
		isDictating,
		startedAt,
		// The live words belong to this tab's dictation (another tab's show nowhere here).
		liveWords: isDictating || isSettling ? (state.transcript?.text ?? null) : null,
		isDiscardArmed,
		start,
		stop,
		discard,
	};
};

export type Dictation = ReturnType<typeof useDictation>;
