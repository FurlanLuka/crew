// A session opens each message with its spoken line. While the developer talks with that session the line is
// said as soon as its tag closes, mid-turn too, so what it says next is heard like an answer in a conversation.
import { cleanSessionLine } from '../announce/turn.js';
import { isSetupRef } from '../shared/machine-ref.js';
import { newsIdOf } from '../shared/os-tools.js';
import type { Input, PendingAsk, Stamped, State } from '../shared/protocol.js';
import { readSpokenTag } from '../shared/spoken-tags.js';

export interface SessionLine {
	ref: string;
	/** Unique per message, and the same for a turn's end that is reported twice */
	id: string;
	/** Lines of one turn share it: a newer one replaces one not said yet */
	turn: string;
	text: string;
	/** Its session waits on the answer */
	isAsking: boolean;
}

interface Progress {
	turns: number;
	said: Set<string>;
	/** The last turn whose closing line was said: a reconnect may report its end again */
	endedTurnId: string | null;
}

type MessageInput = Extract<Input, { type: 'text_delta' | 'assistant_text' | 'turn_ended' }>;

const isMessage = (input: Input): input is MessageInput =>
	input.type === 'text_delta' || input.type === 'assistant_text' || input.type === 'turn_ended';

/** What the message says so far: a draft grows, the other two are whole. */
const textOf = (input: MessageInput, state: State): string =>
	input.type === 'text_delta' ? (state.sessions[input.ref]?.draft ?? '') : input.text;

/** Which lines were said this turn, per session, so the message and the turn's end never repeat one. */
export class SessionLines {
	private readonly progress = new Map<string, Progress>();

	constructor(private readonly boot: string) {}

	/**
	 * Hands `say` a line not said yet; it returns false when nobody listens, and the line may be tried again.
	 * True when this input's line has been said, now or earlier in its turn.
	 */
	follow({ id, input }: Stamped, state: State, say: (line: SessionLine) => boolean): boolean {
		// Cut off with no turn's end: what the next turn says is new, in the same words too
		if (input.type === 'worker_exited' || input.type === 'conversation_reset') {
			this.startTurn(input.ref);

			return false;
		}

		if (!isMessage(input) || isSetupRef(input.ref)) {
			return false;
		}

		const { ref } = input;
		const progress = this.progress.get(ref) ?? { turns: 0, said: new Set(), endedTurnId: null };
		const turnId = input.type === 'turn_ended' ? (input.turnId ?? null) : null;

		if (turnId !== null && turnId === progress.endedTurnId) {
			return true;
		}

		this.progress.set(ref, progress);

		const tag = readSpokenTag(textOf(input, state));
		const text = tag?.text ?? '';
		const isSaid =
			progress.said.has(text) ||
			this.trySaying(text, say, {
				ref,
				id: newsIdOf(this.boot, ref, turnId ?? id),
				turn: `${ref}/${progress.turns}`,
				isAsking: tag?.isAsking ?? false,
			});

		if (isSaid) {
			progress.said.add(text);
		}

		if (input.type === 'turn_ended') {
			this.startTurn(ref, isSaid ? turnId : null);
		}

		return isSaid;
	}

	private startTurn(ref: string, endedTurnId?: string | null): void {
		const progress = this.progress.get(ref);

		if (progress) {
			this.progress.set(ref, {
				turns: progress.turns + 1,
				said: new Set(),
				endedTurnId: endedTurnId === undefined ? progress.endedTurnId : endedTurnId,
			});
		}
	}

	private trySaying(
		text: string,
		say: (line: SessionLine) => boolean,
		line: Omit<SessionLine, 'text'>,
	): boolean {
		const cleaned = text && cleanSessionLine(text);

		return cleaned ? say({ ...line, text: cleaned }) : false;
	}
}

const listOptions = (labels: string[]): string =>
	labels.length < 2 ? labels.join('') : `${labels.slice(0, -1).join(', ')} or ${labels.at(-1)}`;

const wordsOfAsk = (ask: PendingAsk): string | null => {
	switch (ask.kind) {
		case 'question': {
			const [first] = ask.questions;
			const choices = listOptions(first?.options.map((each) => each.label) ?? []);

			return first ? `${first.question}${choices && ` ${choices}.`}` : null;
		}
		case 'permission':
			return `May I ${ask.summary}?`;
		case 'plan':
			return 'The plan is ready. Do you approve it?';
		case 'command':
		case 'redirect':
		case 'secret':
			// Their own command or switch to confirm; a secret is allowed by a click alone
			return null;
	}
};

/** What a session asks through a card, in words: somebody talking with it may not be looking. */
export const lineOfAsk = (ask: PendingAsk, boot: string): SessionLine | null => {
	const text = cleanSessionLine(wordsOfAsk(ask) ?? '');

	return text && !isSetupRef(ask.ref)
		? {
				ref: ask.ref,
				id: newsIdOf(boot, ask.ref, `ask-${ask.id}`),
				// Its own: it never takes the place of the finding said just before it
				turn: `ask/${ask.id}`,
				text,
				isAsking: true,
			}
		: null;
};
