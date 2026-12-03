// What a session said becomes news for the Voice OS tab: each finished turn goes through the parked
// announcer (src/announce), and a line it would say is posted to the generative-ui session server,
// with the session or task to open. Off while either generative-ui key is missing.
import type { Announce, Announcement } from '../announce/announce.js';
import { createLogger } from '../log.js';
import { isSetupRef, isTaskRef } from '../shared/machine-ref.js';
import { readSessionLabel } from '../shared/machines.js';
import type { Stamped, State } from '../shared/protocol.js';
import { newsIdOf, TOOL } from '../shared/genui-tools.js';
import type { AnnouncePoster, GenuiNews, NewsPriority } from './announce-post.js';

const log = createLogger('genui');

const PRIORITY: Record<Announcement['priority'], NewsPriority> = {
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
}

// null: not news for the tab (a setup session's turn, an empty reply). boot: this Voice OS start's
// own mark, so an id read again after a restart (the store's seq starts over) is new news.
export const readTurnNews = (stamped: Stamped, state: State, boot: string): TurnNews | null => {
	const { input } = stamped;

	if (input.type !== 'turn_ended' || isSetupRef(input.ref) || !input.text.trim()) {
		return null;
	}

	return {
		ref: input.ref,
		id: newsIdOf(boot, input.ref, String(input.turnId ?? stamped.id)),
		label: readSessionLabel(state, input.ref),
		text: input.text,
	};
};

// The narrator words a line without the session's name (it is said in front when the developer is
// elsewhere): a toast always needs it. "asks: push it?" reads "store-front asks: push it?".
export const withSessionName = (label: string, text: string): string =>
	/^asks:/i.test(text) ? `${label} ${text}` : `${label}: ${text}`;

export const toNews = (turn: TurnNews, announcement: Announcement): GenuiNews => ({
	id: turn.id,
	text: withSessionName(turn.label, announcement.text),
	priority: PRIORITY[announcement.priority],
	// The tab's views a toast opens: a task's session has its own view, every other session one.
	open: { tool: isTaskRef(turn.ref) ? TOOL.task : TOOL.session, args: { ref: turn.ref } },
});

interface StartAnnounceFeedParams {
	subscribe: (listener: (stamped: Stamped, state: State) => void) => () => void;
	announce: Announce;
	poster: AnnouncePoster;
	// Both generative-ui keys set: with either missing nothing is worded or posted.
	isOn: () => boolean;
	boot: string;
}

export const startAnnounceFeed = ({
	subscribe,
	announce,
	poster,
	isOn,
	boot,
}: StartAnnounceFeedParams): (() => void) =>
	subscribe((stamped, state) => {
		// Nothing is worded (a model call) when it could not be posted.
		const turn = isOn() && poster.isReady() ? readTurnNews(stamped, state, boot) : null;

		if (!turn) {
			return;
		}

		void announce({
			kind: 'turn_ended',
			label: turn.label,
			text: turn.text,
			asked: null,
			isFocused: false,
			isReportPromised: false,
		})
			.then((announcement) => (announcement ? poster.post(toNews(turn, announcement)) : null))
			.catch((error: unknown) => log.warn('announce not worded', { error: String(error) }));
	});
