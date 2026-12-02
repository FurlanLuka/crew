import type { Store } from '../state/store.js';
import type { ToolCall } from '../tools/definitions.js';
import {
	HOME_SCREEN,
	isSwitchOfferFresh,
	type ListenMode,
	type State,
	type SwitchOffer,
	type VoiceEntry,
} from '../shared/protocol.js';
import { createLogger } from '../log.js';
import { canRun, isActive } from '../shared/active.js';
import { isTaskRef } from '../shared/machine-ref.js';
import { decideDelivery, readSendNowAction } from '../state/delivery.js';
import { hasQuestionSince } from '../state/asks.js';
import type { HandsFreeResult } from '../tools/hands-free.js';
import type { OpenUrl } from '../tools/docs.js';
import type { KernelHandleParams } from './kernel.js';
import { resolveTypedTarget, type UtteranceSource } from './refs.js';
import { readScreenRef } from '../state/helpers.js';
import { readTargetAnswer, settleTarget } from './target.js';
import { readStatusOffer } from './status-offer.js';
import { readSessionLabel } from '../shared/machines.js';
import type { Judge } from '../judge/judge.js';
import { isBareNo, isBareYes, isShortEnoughToAnswer } from '../tools/send.js';
import type { KernelTurnHandle, KernelTurnStart } from '../speech/instant-ack.js';

// A plain switch offer: activate and deactivate offers are answered elsewhere.
const isSwitchKind = (offer: SwitchOffer): boolean => (offer.kind ?? 'switch') === 'switch';

const log = createLogger('router');

interface SendQueuedNowParams {
	ref: string;
	queuedId: string;
	utterance: string;
}

export interface KernelTurn {
	reply: string;
	did: string[];
	// input and ok: what a read was about, so a reply that reads a session back counts as its news.
	calls: (Pick<ToolCall, 'name'> & Partial<Pick<ToolCall, 'input' | 'ok'>>)[];
}

type KernelHandlerOptions = Required<KernelHandleParams>;

export type KernelHandler = (text: string, options: KernelHandlerOptions) => Promise<KernelTurn>;

export interface RouterOptions {
	store: Store;
	kernel: KernelHandler | null;
	// Reads the answer to "For checkout?" in any language.
	judge: Judge;
	now?: () => number;
	// A spoken turn goes to the kernel: the instant ack starts its clock (voice-out decides the rest).
	onKernelTurn?: (turn: KernelTurnStart) => KernelTurnHandle;
}

export interface UtteranceOrigin {
	// Switches how the tab the words came from listens.
	setListenMode?: (mode: ListenMode) => HandsFreeResult;
	// Opens a doc in the tab the words came from; false when there is none.
	openUrl?: OpenUrl;
	// When the developer began saying them; typed words are "said" when routed.
	heardFrom?: number;
	// A dictation with nowhere to go goes back into the input of the tab it came from.
	keepDictation?: (text: string, reason: string) => void;
}

// Read ahead of the words by that Claude (worker.send): it knows what it is reading.
export const DICTATION_NOTE =
	'(Voice OS note — dictated by voice: a brain dump, as heard. Speech to text may have misheard some words.)';

interface AskKernelParams {
	kernel: KernelHandler | null;
	text: string;
	screen: string | null;
	isSpoken: boolean;
	saidAt: number;
	heardFrom: number;
	setListenMode: (mode: ListenMode) => HandsFreeResult;
	openUrl: OpenUrl;
}

// Why a dictation cannot go to the session on screen; null when it can.
export const decideDictationRefusal = (state: State, screen: string | null): string | null => {
	if (!screen || !state.sessions[screen]) {
		return 'no session on screen';
	}

	return state.asks.some((ask) => ask.ref === screen) ? `${screen} waits on an answer` : null;
};

const NO_TAB = (): HandsFreeResult => 'no_tab';
const NO_TAB_TO_OPEN: OpenUrl = () => false;

const NO_KERNEL_MESSAGE =
	'Voice needs the Anthropic key — see the banner. Typing into a session still works.';

export class UtteranceRouter {
	private chain: Promise<void> = Promise.resolve();
	// Utterances handed in and not yet done: a question about to lapse waits for them.
	private routing = 0;

	get isRouting(): boolean {
		return this.routing > 0;
	}
	private now: () => number;

	constructor(private options: RouterOptions) {
		this.now = options.now ?? Date.now;
	}

	handle(
		text: string,
		source: UtteranceSource = 'voice',
		origin: UtteranceOrigin = {},
	): Promise<void> {
		// One utterance at a time, so two can never interleave their effects.
		this.routing += 1;
		this.chain = this.chain
			.then(() => this.run(text, source, origin))
			.catch((error: unknown) => log.error('utterance failed', { error: String(error) }))
			.finally(() => {
				this.routing -= 1;
			});

		return this.chain;
	}

	private async run(text: string, source: UtteranceSource, origin: UtteranceOrigin): Promise<void> {
		const { store, kernel } = this.options;
		const trimmedText = text.trim();
		// The silence the developer hears starts here, not after the checks below.
		const startedAt = this.now();

		if (!trimmedText) {
			return;
		}

		// "For checkout?" waits on these words: a yes or no settles it, anything else keeps the held
		// words on the screen and is routed as usual. Only spoken words answer a spoken question (text
		// typed into a session's box is for that session), and only words said after it was asked.
		const { targetAsk } = store.state;
		const heardFrom = origin.heardFrom ?? this.now();

		if (targetAsk && source === 'voice' && heardFrom >= targetAsk.at) {
			const answer = await readTargetAnswer(
				this.options.judge,
				trimmedText,
				readSessionLabel(store.state, targetAsk.ref),
			);

			// More than a short answer is new words too, whatever it answered: never swallowed.
			const isOnlyAnswer = answer !== 'other' && isShortEnoughToAnswer(trimmedText);

			settleTarget(store, answer === 'yes');
			log.info('target answered', { answer, isOnlyAnswer });

			if (isOnlyAnswer) {
				return;
			}
		}

		// Voice OS's own open offer ("Switch to checkout?", "Send it now?") answered with a bare yes or no
		// is code's to answer, never the kernel's: a "no" can look like a reply to that session's update,
		// and a refused forward was once answered from memory instead of switching (debug note 49). A
		// question asked after the offer is what a bare answer answers: then the kernel reads it.
		const offer = store.state.switchOffer;
		const offerAnswer =
			offer &&
			source === 'voice' &&
			isSwitchOfferFresh(offer, heardFrom) &&
			!hasQuestionSince(store.state, offer.at)
				? await this.readOfferAnswer(offer, trimmedText)
				: null;

		if (offer && offerAnswer === 'no') {
			log.info('switch offer declined', { ref: offer.ref });
			store.dispatch({ type: 'switch_offer_closed', at: offer.at });
			// In the screen's voice log like any turn: debug notes read what was said there.
			store.dispatch({
				type: 'voice_logged',
				screen: readScreenRef(store.state) ?? HOME_SCREEN,
				entry: {
					utterance: trimmedText,
					did: ['switch offer declined'],
					reply: '',
					at: this.now(),
				},
			});

			return;
		}

		// "Okay, after its current work. Send it now?": the queued words go now (they cut the current
		// work, as "send it now" does).
		if (offer?.kind === 'send_now' && offer.queuedId && offerAnswer === 'yes') {
			this.sendQueuedNow({ ref: offer.ref, queuedId: offer.queuedId, utterance: trimmedText });

			return;
		}

		if (offer && isSwitchKind(offer) && offerAnswer === 'yes') {
			this.acceptSwitchOffer(offer.ref, trimmedText);

			return;
		}

		// Captured before anything runs: a switch_view during the turn does not move it.
		const screen = readScreenRef(store.state);
		const saidAt = this.now();

		// Text typed into a session's own box is typing to that Claude, not a kernel turn.
		const typedTarget = source === 'typed' ? resolveTypedTarget(store.state, trimmedText) : null;

		// Typed or dictated to a session that is not active: kept for it, and Voice OS asks to activate it.
		// A task is never active, yet runs when written to: its words go straight to it.
		const writtenTo = typedTarget ?? (source === 'dictated' ? screen : null);
		const isRunnableTask =
			writtenTo !== null && isTaskRef(writtenTo) && canRun(store.state, writtenTo);

		if (
			writtenTo &&
			store.state.sessions[writtenTo] &&
			!isActive(store.state, writtenTo) &&
			!isRunnableTask
		) {
			log.info('words for an inactive session: asked to activate', { source, ref: writtenTo });
			// Its queue keeps them (nothing starts it); a yes activates it and its start sends them.
			store.dispatch({
				type: 'send',
				ref: writtenTo,
				text: trimmedText,
				...(source === 'dictated' ? { note: DICTATION_NOTE } : {}),
			});
			store.dispatch({ type: 'offer_switch', ref: writtenTo, kind: 'activate' });

			return;
		}

		if (source === 'dictated') {
			this.sendDictation(trimmedText, screen, saidAt, origin);

			return;
		}

		if (typedTarget) {
			// Typing is writing to that Claude: it goes aside only when the developer says "by the way".
			const status = store.state.sessions[typedTarget]?.status ?? 'stopped';
			const isAside = decideDelivery({ status, utterance: trimmedText }) === 'aside';

			log.info('route', { source, to: typedTarget, aside: isAside, text: trimmedText });
			store.dispatch({
				type: 'send',
				ref: typedTarget,
				text: trimmedText,
				...(isAside ? { aside: true } : {}),
			});

			return;
		}

		log.info('route', { source, to: 'kernel', screen, text: trimmedText });
		// "Switch to checkout?" is answered by these words or let go: a yes switches in this turn. Words
		// said before it was asked leave it to its own lapse.
		const offerAt = isSwitchOfferFresh(store.state.switchOffer, heardFrom)
			? store.state.switchOffer.at
			: null;

		// Spoken words only: typed ones are read, and nobody waits in silence for them.
		const kernelTurn =
			source === 'voice' && kernel
				? this.options.onKernelTurn?.({ text: trimmedText, startedAt })
				: undefined;
		let entry: VoiceEntry;

		try {
			entry = await this.askKernel({
				kernel,
				text: trimmedText,
				screen,
				isSpoken: source === 'voice',
				saidAt,
				heardFrom: origin.heardFrom ?? saidAt,
				setListenMode: origin.setListenMode ?? NO_TAB,
				openUrl: origin.openUrl ?? NO_TAB_TO_OPEN,
			});
		} finally {
			kernelTurn?.cancel();
		}

		store.dispatch({ type: 'voice_logged', screen: screen ?? HOME_SCREEN, entry });

		if (offerAt !== null) {
			store.dispatch({ type: 'switch_offer_closed', at: offerAt });
		}
	}

	private sendQueuedNow({ ref, queuedId, utterance }: SendQueuedNowParams): void {
		const { store } = this.options;
		const action = readSendNowAction(store.state, ref, queuedId);

		log.info('send now accepted', { ref, all: action.type === 'promote_all_queued' });
		// The reducer answers the offer and says what happened ("Sending it now." / "It already went.").
		store.dispatch(action);
		store.dispatch({
			type: 'voice_logged',
			screen: readScreenRef(store.state) ?? HOME_SCREEN,
			entry: { utterance, did: ['send it now: yes'], reply: '', at: this.now() },
		});
	}

	// Both readings at once: a yes is not kept waiting behind the no's judge call. Only offers a yes
	// answers in code ask for one.
	private async readOfferAnswer(offer: SwitchOffer, text: string): Promise<'yes' | 'no' | null> {
		const { judge } = this.options;
		const isYesAnswered = offer.kind === 'send_now' ? Boolean(offer.queuedId) : isSwitchKind(offer);
		const [isNo, isYes] = await Promise.all([
			isBareNo(judge, text),
			isYesAnswered ? isBareYes(judge, text) : false,
		]);

		return isNo ? 'no' : isYes ? 'yes' : null;
	}

	private acceptSwitchOffer(ref: string, utterance: string): void {
		const { store } = this.options;
		// Logged where it was said, like the no: the switch moves the screen.
		const screen = readScreenRef(store.state) ?? HOME_SCREEN;

		log.info('switch offer accepted', { ref });
		// Said like the kernel's switch: "Switching to checkout.", then what it held plays.
		store.dispatch({ type: 'switch_view', view: { kind: 'session', ref }, announce: true });

		store.dispatch({
			type: 'voice_logged',
			screen,
			entry: { utterance, did: [`switched to ${ref}`], reply: '', at: this.now() },
		});
	}

	private sendDictation(
		text: string,
		screen: string | null,
		saidAt: number,
		origin: UtteranceOrigin,
	): void {
		const { store } = this.options;
		const reason = decideDictationRefusal(store.state, screen);

		// Never through the kernel: a long dump would be read for commands, and could answer a permission.
		if (reason || !screen) {
			log.info('dictation kept in the input', { reason, chars: text.length });
			origin.keepDictation?.(text, reason ?? 'no session on screen');
			store.dispatch({
				type: 'spoken',
				text: 'Dictation not sent — it is in the text box.',
				source: 'alert',
			});

			return;
		}

		const status = store.state.sessions[screen]?.status ?? 'stopped';
		const isAside = decideDelivery({ status, utterance: text }) === 'aside';

		log.info('route', { source: 'dictated', to: screen, aside: isAside, chars: text.length });
		store.dispatch({
			type: 'send',
			ref: screen,
			text,
			note: DICTATION_NOTE,
			...(isAside ? { aside: true } : {}),
		});
		store.dispatch({
			type: 'voice_logged',
			screen,
			entry: { utterance: text, did: [`dictated to ${screen}`], reply: '', at: saidAt },
		});
	}

	private async askKernel({
		kernel,
		text,
		screen,
		isSpoken,
		saidAt,
		heardFrom,
		setListenMode,
		openUrl,
	}: AskKernelParams): Promise<VoiceEntry> {
		const { store } = this.options;

		if (!kernel) {
			store.dispatch({ type: 'spoken', text: NO_KERNEL_MESSAGE, source: 'kernel' });

			return { utterance: text, did: [], reply: NO_KERNEL_MESSAGE, at: saidAt };
		}

		try {
			const turn = await kernel(text, {
				forwardTo: screen,
				screen,
				isSpoken,
				heardFrom,
				setListenMode,
				openUrl,
			});
			const isIgnored =
				!turn.reply &&
				turn.calls.every((call) => call.name === 'ignore_words') &&
				turn.calls.length > 0;
			// Queued after the answer, which the kernel's reply already put in line.
			const offered = isSpoken
				? readStatusOffer({ state: store.state, calls: turn.calls, reply: turn.reply })
				: null;

			if (offered) {
				log.info('status of another session: switch offered', { ref: offered });
				store.dispatch({ type: 'offer_switch', ref: offered });
			}

			return {
				utterance: text,
				did: turn.did,
				reply: turn.reply,
				at: saidAt,
				...(isIgnored ? { isIgnored: true as const } : {}),
			};
		} catch (error) {
			log.error('kernel failed', { error: String(error) });
			store.dispatch({
				type: 'spoken',
				text: 'Voice OS could not handle that just now.',
				source: 'alert',
			});

			return { utterance: text, did: [], reply: '', at: saidAt, isFailed: true };
		}
	}
}
