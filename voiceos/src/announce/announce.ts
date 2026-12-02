// What a future narrator would say about a session: parked when voice left Voice OS, so the
// narrator, the status recap and the worded follow-ups survive in one place. Nothing in the app
// calls it. Its one door: a session event in, the line to speak (or nothing) out.
import { createNarrator, type NarrateFunction } from './narrator.js';
import { createRecapWriter, type WriteRecap } from './recap-writer.js';
import { composeRecapFallback, type RecapInput } from './recap.js';
import { createVoiceLineWriter } from './follow-up-writer.js';
import type { FollowUpInput } from './follow-up-prompt.js';
import type { FollowUpFacts } from './facts.js';
import { readSpokenTag, stripSpokenTag } from '../shared/spoken-tags.js';
import { cleanSessionLine, narrateFromTag, settleOwedReport } from './turn.js';
import { cleanSpokenText } from './speech-text.js';

export type AnnouncePriority = 'high' | 'normal' | 'low';

export interface Announcement {
	text: string;
	priority: AnnouncePriority;
}

export type SessionEvent =
	// asked: the developer's last words to it; isReportPromised: they wait to hear how it went.
	| {
			kind: 'turn_ended';
			label: string;
			text: string;
			asked: string | null;
			isFocused: boolean;
			isReportPromised: boolean;
	  }
	| { kind: 'aside_answered'; label: string; question: string; answer: string; isFocused: boolean }
	| { kind: 'status_asked'; recap: RecapInput }
	// fixedText: the plain line said when no worded one is ready; lastAck: what was just said.
	| { kind: 'follow_up'; facts: FollowUpFacts; fixedText: string; lastAck?: string | null };

export type Announce = (event: SessionEvent) => Promise<Announcement | null>;

/** The model calls behind each event: swapped in specs, so nothing reaches the network. */
export interface AnnounceWriters {
	narrate: NarrateFunction;
	writeRecap: WriteRecap;
	wordFollowUp: (input: FollowUpInput) => Promise<string | null>;
}

interface CreateAnnouncerParams {
	apiKey: string | null;
	writers?: Partial<AnnounceWriters>;
}

const ASIDE_FALLBACK_WORDS = 40;

const announceTurn = async (
	event: Extract<SessionEvent, { kind: 'turn_ended' }>,
	narrate: NarrateFunction,
): Promise<Announcement | null> => {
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

const announceAside = async (
	event: Extract<SessionEvent, { kind: 'aside_answered' }>,
	narrate: NarrateFunction,
): Promise<Announcement | null> => {
	// The fork answers with the session's own spoken line: said as it is, no summary.
	const tag = readSpokenTag(event.answer);
	const body = stripSpokenTag(event.answer);
	const text = tag
		? cleanSessionLine(tag.text)
		: (
				await narrate({
					label: event.label,
					text: body,
					asked: event.question,
					focused: event.isFocused,
				})
			).text.trim() || cleanSpokenText(body, ASIDE_FALLBACK_WORDS);

	return text ? { text, priority: 'high' } : null;
};

export const createAnnouncer = ({ apiKey, writers = {} }: CreateAnnouncerParams): Announce => {
	const narrate = writers.narrate ?? createNarrator(apiKey);
	const writeRecap = writers.writeRecap ?? createRecapWriter({ apiKey });
	const wordFollowUp = writers.wordFollowUp ?? createVoiceLineWriter({ apiKey }).followUp;

	return async (event) => {
		switch (event.kind) {
			case 'turn_ended':
				return announceTurn(event, narrate);
			case 'aside_answered':
				return announceAside(event, narrate);
			case 'status_asked': {
				const worded = await writeRecap(event.recap);

				return { text: worded ?? composeRecapFallback(event.recap), priority: 'high' };
			}
			case 'follow_up': {
				const worded = await wordFollowUp({
					facts: event.facts,
					fixedText: event.fixedText,
					lastAck: event.lastAck ?? null,
				});

				return { text: worded ?? event.fixedText, priority: 'high' };
			}
		}
	};
};
