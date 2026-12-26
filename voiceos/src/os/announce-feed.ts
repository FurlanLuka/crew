// What a session said becomes news for Chat: each finished turn goes through the
// announcer (src/announce), and a line it would say goes to the tab the developer looked at last,
// with the session or task to open. A session being talked with says its own lines instead, each as it is
// written (session-lines.ts).
import type { Announce, Announcement } from '../announce/announce.js';
import { createLogger } from '../log.js';
import { isRemoteSetupRef, isTaskRef } from '../shared/machine-ref.js';
import { readSpokenTag } from '../shared/spoken-tags.js';
import { readSessionLabel } from '../shared/machines.js';
import type { Stamped, State } from '../shared/protocol.js';
import { newsIdOf, TOOL } from '../shared/os-tools.js';
import type { Announcement as News, AnnouncePriority } from '../shared/os-protocol.js';
import type { SessionLineNews } from './announcer.js';
import type { Os } from './os.js';
import { listNewAskLines, readAskLine } from './ask-lines.js';
import { type SessionLine, SessionLines } from './session-lines.js';

const log = createLogger('os');

const PRIORITY: Record<Announcement['priority'], AnnouncePriority> = {
	high: 'urgent',
	normal: 'normal',
	low: 'low',
};

export interface TurnNews {
	ref: string;
	// Unique per turn: a retry of the same news is not shown twice.
	id: string;
	label: string;
	text: string;
	// The developer's last words to it, which the reply answers.
	asked: string | null;
}

interface ReadTurnNewsParams {
	stamped: Stamped;
	// The state before this input: the turn's end clears what it answered.
	before: State;
	state: State;
	// This crew server start's own mark, so an id read again after a restart (the store's seq starts
	// over) is new news.
	boot: string;
}

// null: not news for the tab — a remote's setup session's turn, an empty reply, or a turn that answered no
// send (one the session started itself, or a reply cut off by an interrupt) unless the session
// wrote its own line for it.
export const readTurnNews = ({
	stamped,
	before,
	state,
	boot,
}: ReadTurnNewsParams): TurnNews | null => {
	const { input } = stamped;

	if (input.type !== 'turn_ended' || isRemoteSetupRef(input.ref) || !input.text.trim()) {
		return null;
	}

	const session = before.sessions[input.ref];

	if (!session?.currentSendId && !readSpokenTag(input.text)) {
		return null;
	}

	return {
		ref: input.ref,
		id: newsIdOf(boot, input.ref, String(input.turnId ?? stamped.id)),
		label: readSessionLabel(state, input.ref),
		text: input.text,
		asked: session?.requests.at(-1)?.text ?? null,
	};
};

// The narrator words a line without the session's name (it is said in front when the developer is
// elsewhere): a toast always needs it. "asks: push it?" reads "store-front asks: push it?".
export const withSessionName = (label: string, text: string): string =>
	/^asks:/i.test(text) ? `${label} ${text}` : `${label}: ${text}`;

// What the tab's protocol takes: a long line is cut, never refused.
const MAX_ID = 200;
const MAX_TEXT = 300;

const clip = (value: string, max: number): string =>
	value.length <= max ? value : `${value.slice(0, max - 1).trimEnd()}…`;

export const toNews = (turn: TurnNews, announcement: Announcement): News => ({
	id: turn.id.slice(0, MAX_ID),
	text: clip(withSessionName(turn.label, announcement.text).replace(/\s+/g, ' ').trim(), MAX_TEXT),
	priority: PRIORITY[announcement.priority],
	// The tab's views a toast opens: a task's session has its own view, every other session one.
	open: {
		tool: isTaskRef(turn.ref) ? TOOL.task : TOOL.session,
		args: { ref: turn.ref },
	},
});

// Said in full; its toast text is only for a developer who has moved to another card by then.
// Held while a confirmation waits, unlike urgent news: two questions at once leave a "yes" to chance.
const toLineNews = (
	{ ref, id, turn, text, isAsking }: SessionLine,
	label: string,
): SessionLineNews => ({
	...toNews({ ref, id, label, text, asked: null }, { text, priority: 'normal' }),
	line: { turn, text, isAsking },
});

// The news text also names the choice that opens it, which the model that picks an action reads: the
// question's own words stay out of it.
const toAskNews = (line: SessionLine, label: string, isStale: () => boolean): SessionLineNews => {
	const news = toLineNews(line, label);

	return {
		...news,
		text: clip(withSessionName(label, 'asks: can you answer it?'), MAX_TEXT),
		line: { ...news.line, isStale },
	};
};

interface StartAnnounceFeedParams {
	subscribe: (listener: (stamped: Stamped, state: State) => void) => () => void;
	// The store's state when the feed starts: each input is read against the one before it.
	initialState: State;
	announce: Announce;
	// Where the news goes: asked first, so no wording (a model call) is paid for that nobody would see.
	tab: Pick<Os, 'canAnnounce' | 'announce' | 'sayLine'>;
	boot: string;
}

export const startAnnounceFeed = ({
	subscribe,
	initialState,
	announce,
	tab,
	boot,
}: StartAnnounceFeedParams): (() => void) => {
	let previous = initialState;
	const lines = new SessionLines(boot);

	return subscribe((stamped, state) => {
		const before = previous;

		previous = state;

		for (const line of listNewAskLines({ before, state, boot })) {
			tab.sayLine(
				toAskNews(line, readSessionLabel(state, line.ref), () => {
					return readAskLine(previous, line.ref, boot)?.id !== line.id;
				}),
			);
		}

		const isSaid = lines.follow(stamped, state, (line) =>
			tab.sayLine(toLineNews(line, readSessionLabel(state, line.ref))),
		);

		if (isSaid) {
			return;
		}

		const turn = tab.canAnnounce() ? readTurnNews({ stamped, before, state, boot }) : null;

		if (!turn) {
			return;
		}

		void announce({
			kind: 'turn_ended',
			label: turn.label,
			text: turn.text,
			asked: turn.asked,
			isFocused: false,
			isReportPromised: false,
		})
			.then((announcement) => {
				if (announcement) {
					tab.announce(toNews(turn, announcement));
				}
			})
			.catch((error: unknown) => log.warn('announce not worded', { error: String(error) }));
	});
};
