// This tab's dictation: the mic button starts it, Done ends it and its words come back into the box
// (dictation_kept), Discard throws it away. Its live words come to this tab alone (dictation_words).
// The mic opens per dictation and is let go after it, so the browser's recording light is on only
// while words are taken.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ClientMessage, State } from '../shared/protocol.js';
import { Mic } from './audio.js';
import { clientLog } from './client-log.js';
import { canDictate } from './keys.js';
import type { MicStatus } from './types.js';
import type { DictationFeed } from './use-connection.js';

// Discard asks once more: a misclick must not throw away a long dictation.
const DISCARD_CONFIRM_MS = 3000;
// After Done the dictation is settling until the server's final words come back (or its error):
// a server that never answers, or a dictation with nothing in it, lets go after this.
const SETTLE_MAX_MS = 10_000;

interface UseDictationParams {
	state: State;
	// readDictationScreen of the view: a dictation belongs to the screen it started on.
	screen: string;
	isConnected: boolean;
	feed: DictationFeed;
	send: (message: ClientMessage) => void;
	sendBinary: (chunk: ArrayBuffer) => void;
}

export const useDictation = ({
	state,
	screen,
	isConnected,
	feed,
	send,
	sendBinary,
}: UseDictationParams) => {
	const micRef = useRef<Mic | null>(null);
	// Set synchronously on press and Done: a Done while the mic is still opening must not be lost.
	const isPressedRef = useRef(false);
	// Mirrors isSettling for the unmount clean-up, which sees only the first render's values.
	const isSettlingRef = useRef(false);
	// The screen the dictation started on; null while none is under way.
	const startedOnRef = useRef<string | null>(null);
	const [micStatus, setMicStatus] = useState<MicStatus>('idle');
	const [startedAt, setStartedAt] = useState<number | null>(null);
	// Done was pressed and the final words have not come back yet: the words heard so far stay, and
	// the dictation still belongs to its screen.
	const [isSettling, setIsSettling] = useState(false);
	// Left its screen while settling: final words that were already on their way go to no box.
	const isDroppingKeptRef = useRef(false);
	const [isDiscardArmed, setIsDiscardArmed] = useState(false);
	const isDictating = startedAt !== null;
	const isAvailable = canDictate(state);
	const hasLiveWords = Boolean(feed.words);
	const { error, dismissError, takeKept } = feed;
	const kept = isDroppingKeptRef.current ? null : feed.kept;

	isSettlingRef.current = isSettling;

	const letGo = useCallback(() => {
		micRef.current?.close();
		micRef.current = null;
	}, []);

	const reset = useCallback(() => {
		isPressedRef.current = false;
		startedOnRef.current = null;
		letGo();
		setStartedAt(null);
		setIsDiscardArmed(false);
		setIsSettling(false);
		setMicStatus('idle');
	}, [letGo]);

	// Leaving the page lets go of the device, and of the dictation: words heard for a box that is
	// gone would come back to nothing.
	useEffect(
		() => () => {
			if (isPressedRef.current || isSettlingRef.current) {
				send({ type: 'ptt_cancel' });
				takeKept();
			}

			letGo();
		},
		[send, letGo, takeKept],
	);

	// The server could not run the dictation (no key, Soniox failed): it is over, the box says why.
	useEffect(() => {
		if (error) {
			clientLog('warn', 'mic', 'dictation refused by the server');
			reset();
		}
	}, [error, reset]);

	const start = useCallback(async () => {
		// The previous dictation's tail still streams: its words are on their way.
		if (isPressedRef.current || micRef.current) {
			clientLog('info', 'mic', 'press ignored', { reason: 'a dictation is under way' });

			return;
		}

		isPressedRef.current = true;
		isDroppingKeptRef.current = false;
		startedOnRef.current = screen;
		setIsSettling(false);
		dismissError();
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
			// Nothing reached the server: no words will come back to wait for.
			isSettlingRef.current = false;
			setIsSettling(false);

			return;
		}

		if (sampleRate === null) {
			isPressedRef.current = false;
			letGo();
			clientLog('warn', 'mic', 'mic denied');
			setMicStatus('denied');

			return;
		}

		microphone.press(() => send({ type: 'ptt_start', sampleRate }));
		setMicStatus('live');
		setStartedAt(Date.now());
	}, [screen, send, sendBinary, letGo, dismissError]);

	const stop = useCallback(() => {
		if (!isPressedRef.current) {
			return;
		}

		isPressedRef.current = false;
		setStartedAt(null);
		setIsDiscardArmed(false);
		setMicStatus('idle');
		isSettlingRef.current = true;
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

		send({ type: 'ptt_cancel' });
		reset();
	}, [hasLiveWords, isDiscardArmed, send, reset]);

	useEffect(() => {
		if (!isDiscardArmed) {
			return;
		}

		const timer = setTimeout(() => setIsDiscardArmed(false), DISCARD_CONFIRM_MS);

		return () => clearTimeout(timer);
	}, [isDiscardArmed]);

	// Settled by the final words, not by the live ones going: a Done pressed before any live words
	// came has none to lose, and its final words must still land only on its own screen.
	useEffect(() => {
		if (isSettling && feed.kept) {
			setIsSettling(false);
		}
	}, [isSettling, feed.kept]);

	useEffect(() => {
		if (!isSettling) {
			return;
		}

		const timer = setTimeout(() => setIsSettling(false), SETTLE_MAX_MS);

		return () => clearTimeout(timer);
	}, [isSettling]);

	// Words that came back after their dictation was cancelled are taken here, never by a box.
	useEffect(() => {
		if (isDroppingKeptRef.current && feed.kept) {
			clientLog('info', 'mic', 'late dictation words dropped', { reason: 'the screen changed' });
			takeKept();
		}
	}, [feed.kept, takeKept]);

	// Another screen: the dictation was for the box it left. Cancelled, Done or not, so its words
	// land nowhere — never in the box now on screen. The view is the server's, so a session opened
	// in another tab ends this tab's dictation too.
	useEffect(() => {
		const startedOn = startedOnRef.current;

		if (startedOn === null || startedOn === screen) {
			return;
		}

		if (isPressedRef.current || isSettlingRef.current || micRef.current) {
			clientLog('info', 'mic', 'dictation cancelled', { reason: 'the screen changed' });
			send({ type: 'ptt_cancel' });
			takeKept();
			isDroppingKeptRef.current = true;
			// The server drops a cancelled dictation; this only covers words already on their way.
			setTimeout(() => {
				isDroppingKeptRef.current = false;
			}, SETTLE_MAX_MS);
		}

		reset();
	}, [screen, send, takeKept, reset]);

	// A tab that drops loses its dictation on the server: this page only has to stop recording.
	useEffect(() => {
		if (!isConnected && (isDictating || micRef.current)) {
			reset();
		}
	}, [isConnected, isDictating, reset]);

	return {
		isAvailable,
		micStatus,
		isDictating,
		startedAt,
		// Only this tab's dictation's words ever reach it.
		liveWords: isDictating || isSettling ? feed.words : null,
		kept,
		// Done pressed, its final words not back yet: the dictation is not over for Esc either.
		isSettling,
		takeKept,
		error,
		dismissError,
		isDiscardArmed,
		start,
		stop,
		discard,
	};
};

export type Dictation = ReturnType<typeof useDictation>;
