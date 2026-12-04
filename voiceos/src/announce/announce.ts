// What a session's finished turn becomes as one line of news for the Voice OS tab (genui/announce-feed.ts
// is its caller): the session's own <spoken> line when it wrote one, else the narrator's summary.
import { createNarrator, type NarrateFunction } from './narrator.js';
import { readSpokenTag, stripSpokenTag } from '../shared/spoken-tags.js';
import { narrateFromTag, settleOwedReport } from './turn.js';

export type AnnouncePriority = 'high' | 'normal' | 'low';

export interface Announcement {
	text: string;
	priority: AnnouncePriority;
}

// asked: the developer's last words to it; isReportPromised: they wait to hear how it went.
export interface SessionEvent {
	kind: 'turn_ended';
	label: string;
	text: string;
	asked: string | null;
	isFocused: boolean;
	isReportPromised: boolean;
}

export type Announce = (event: SessionEvent) => Promise<Announcement | null>;

/** The model call behind an event: swapped in specs, so nothing reaches the network. */
export interface AnnounceWriters {
	narrate: NarrateFunction;
}

interface CreateAnnouncerParams {
	apiKey: string | null;
	writers?: Partial<AnnounceWriters>;
}

export const createAnnouncer = ({ apiKey, writers = {} }: CreateAnnouncerParams): Announce => {
	const narrate = writers.narrate ?? createNarrator(apiKey);

	return async (event) => {
		const tag = readSpokenTag(event.text);
		const body = stripSpokenTag(event.text);
		const narration = tag
			? narrateFromTag(tag)
			: settleOwedReport({
					narration: await narrate({
						label: event.label,
						text: body,
						asked: event.asked,
						focused: event.isFocused,
						isReportPromised: event.isReportPromised,
					}),
					isOwed: event.isReportPromised,
					sessionText: body,
				});

		if (!narration.speak || !narration.text.trim()) {
			return null;
		}

		return {
			text: narration.text,
			priority: event.isReportPromised ? 'high' : narration.priority,
		};
	};
};
