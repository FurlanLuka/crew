import { createLogger } from '../log.js';
import {
	CLOSE_CODE,
	type ClientMessage,
	MIN_SUPPORTED_PROTOCOL,
	PROTOCOL_VERSION,
} from '../shared/os-protocol.js';
import type { LiveSession } from './live-session.js';
import { ProviderKeyError } from './providers/provider-key.js';
import { findPane } from './rules/workspace-rules.js';
import { ANNOUNCED_OPEN_LABEL } from './session/announced-offer.js';
import { type ChipPlan, chipCommandOf } from './session/chip-command.js';
import { codeOf, isDone, isShown, type Outcome, refused, SPOKEN } from './session/outcome.js';

const log = createLogger('os');

/** What the person reads when voice can't start; the reason goes to the log, not the screen. */
export const VOICE_FAILED_MESSAGE = "Voice couldn't start. Try again in a moment.";

/** How long voice asked for by the mic waits for the field it writes into. */
export const FIELD_WAIT_MS = 3_000;

export const isSupportedProtocol = (version: number): boolean =>
	version >= MIN_SUPPORTED_PROTOCOL && version <= PROTOCOL_VERSION;

/**
 * The request a refused frame was answering, when it is a tool_result whose id can still be read: its run
 * fails now instead of waiting out its timeout.
 */
export const brokenResultRequestId = (frame: unknown): string | null =>
	frame !== null &&
	typeof frame === 'object' &&
	'type' in frame &&
	frame.type === 'tool_result' &&
	'requestId' in frame &&
	typeof frame.requestId === 'string'
		? frame.requestId
		: null;

export interface DispatchContext {
	live: LiveSession;
	/** Ends this browser's socket */
	close: (code: number, reason: string) => void;
	/** The person is looking at this tab now */
	onSeen: () => void;
	/** The page is on its device's screen, or no longer is */
	onScreen: (isOn: boolean) => void;
}

/** One browser message, carried out. Clicks take the same path as voice: a session command. */
export const dispatch = async (
	{ live, close, onSeen, onScreen }: DispatchContext,
	message: ClientMessage,
): Promise<void> => {
	const { session, relay } = live;

	const clickedAs = (label: string, run: (turnId: string) => Promise<Outcome>) => {
		const turnId = session.newId('t');

		return clicked(live, { label, turnId, run: () => run(turnId) });
	};

	switch (message.type) {
		case 'hello':
			return hello({ live, close }, message);
		case 'tool_result':
			session.link.receive(message);

			return;
		case 'run_action': {
			const { paneId, resultId, actionId, args, isOnAnyCard } = message;

			return clickedAs(actionId, (turnId) =>
				session.perform({
					type: 'click',
					paneId,
					resultId,
					actionId,
					...(args ? { args } : {}),
					...(isOnAnyCard ? { isOnAnyCard } : {}),
					turnId,
				}),
			);
		}
		case 'confirm': {
			const { answer, pendingId } = message;

			return clickedAs(answer === 'yes' ? 'Yes' : 'Cancel', (turnId) =>
				session.perform({ type: 'confirm', answer, pendingId, turnId, source: 'click' }),
			);
		}
		case 'focus':
			return clickedAs('go back', (turnId) =>
				session.perform({ type: 'focus', groupId: message.groupId, turnId }),
			);
		case 'close':
			return clickedAs(
				`close ${findPane(session.state, message.paneId)?.result.title ?? 'pane'}`,
				(turnId) => session.perform({ type: 'close', paneId: message.paneId, turnId }),
			);
		case 'undo':
			return clickedAs('Undo', (turnId) =>
				session.perform({ type: 'undo', turnId, historyDepth: message.historyDepth }),
			);
		case 'open_announced':
			return clickedAs(ANNOUNCED_OPEN_LABEL, (turnId) =>
				session.perform({
					type: 'open_announced',
					announcementId: message.announcementId,
					turnId,
				}),
			);
		case 'report':
			await session.perform({ type: 'report', panes: message.panes });

			return;
		case 'run_suggestion':
			return runSuggestion(live, message);
		case 'say':
			return said(live, message.text, message.source);
		case 'dictation': {
			const { op, text = '' } = message;

			if (op === 'set') {
				await session.perform({ type: 'dictation', op, text, turnId: null });

				return;
			}

			return clickedAs(op === 'send' ? 'Send' : 'Cancel', (turnId) => {
				const { isDictating } = session;
				const outcome = session.perform({ type: 'dictation', op, turnId });

				if (op === 'cancel' && isDictating) {
					relay.dropHearing(outcome);
				}

				return outcome;
			});
		}
		case 'voice':
			if (message.on) {
				return startVoice(live, message.isForDictation === true);
			}

			relay.stop('turned off');

			return;
		case 'position':
			relay.position({
				messageIndex: message.message_index,
				playedS: message.played_s,
				done: message.done,
			});

			return;
		case 'listen':
			session.setPaused(false);

			return;
		case 'seen':
			onSeen();

			return;
		case 'on_screen':
			onScreen(message.on);
	}
};

const hello = async (
	{ live: { session, relay, announcer }, close }: Pick<DispatchContext, 'live' | 'close'>,
	{ protocolVersion, manifest }: Extract<ClientMessage, { type: 'hello' }>,
): Promise<void> => {
	if (!isSupportedProtocol(protocolVersion)) {
		session.emit({
			type: 'error',
			code: 'PROTOCOL_MISMATCH',
			message: `server speaks protocol ${MIN_SUPPORTED_PROTOCOL} to ${PROTOCOL_VERSION}`,
		});
		close(CLOSE_CODE.OUTDATED, 'protocol mismatch');

		return;
	}

	// Told before the panes load: a page that no longer wants voice ends it at once
	relay.repeatStatus();
	await session.perform({ type: 'hello', manifest });
	// Anything held while nobody was connected can go out now that its target can be resolved
	void announcer.pump();
};

const startVoice = async (
	{ relay, whenDictating }: LiveSession,
	isForDictation: boolean,
): Promise<void> => {
	relay.limitToDictation(isForDictation);

	if (!relay.canTalk) {
		// The mic's click asks for both: the page may hold the field's opening until its card's last report
		// went, so it can come after this
		if (!(await whenDictating(FIELD_WAIT_MS))) {
			relay.failed({
				message: SPOKEN.voiceNotStarted,
				...(relay.hasTalkKeys ? {} : { isKeyProblem: true }),
			});

			return;
		}
	}

	try {
		await relay.start();
	} catch (error) {
		log.warn('voice failed to start', { error: String(error) });
		relay.failed(
			error instanceof ProviderKeyError
				? { message: SPOKEN.keyProblem(error), isKeyProblem: true }
				: { message: VOICE_FAILED_MESSAGE },
		);
	}
};

/** A chip runs as what it was made for; once that has changed it is refused. */
const runSuggestion = async (
	live: LiveSession,
	{ key, stamp }: Extract<ClientMessage, { type: 'run_suggestion' }>,
): Promise<void> => {
	const { session } = live;
	const chip = session.view().suggestions.find((s) => s.key === key);
	const label = chip?.label ?? key;
	const turnId = session.newId('t');
	const plan: ChipPlan = chip
		? chipCommandOf({ key, stamp, state: session.state, roots: session.roots(), turnId })
		: { kind: 'stale' };

	if (plan.kind === 'say') {
		// A click, not the person's words: a verbatim param never takes a chip's label
		return said(live, label, 'click');
	}

	return clicked(live, {
		label,
		turnId,
		run: async () =>
			plan.kind === 'command'
				? session.perform(plan.command)
				: refused('STALE_ACTION', SPOKEN.staleClick),
	});
};

/** A click takes the same path as voice; Omnio hears about it as an event, the page shows it as a turn. */
const clicked = async (
	{ observer, session, relay }: LiveSession,
	{ label, turnId, run }: { label: string; turnId: string; run: () => Promise<Outcome> },
): Promise<void> => {
	// Said before the click, so it goes before it: the click may take its pane away
	void observer.releaseHeld({ keepsScreen: true });
	const outcome = await run();

	session.emit({
		type: 'turn',
		turnId,
		phase: 'speaking',
		heard: label,
		reply: outcome.speech,
		via: 'click',
		call: codeOf(outcome) ?? '',
	});

	if (relay.isOn) {
		relay.clicked(label, {
			done: isDone(outcome),
			speech: outcome.speech,
			isSeen: isShown(outcome),
		});
	}
};

/** Words for the workspace: with voice on, Omnio hears them and calls the workspace tool itself. */
const said = async (
	{ observer, relay, session }: LiveSession,
	text: string,
	source: 'typed' | 'click',
): Promise<void> => {
	// Typed into a dictation: text for the field, which the voice model has no part in. Paused, that model
	// is not heard either
	if (relay.isOn && relay.canTalk && !session.isDictating && !session.isPaused) {
		relay.userText(text);

		return;
	}

	await observer.say({ text, source });
};
