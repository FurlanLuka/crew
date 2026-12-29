// What a phone shows, pure: which session, what it wants, and what it was at (push-about.ts).
import { createHmac } from 'node:crypto';
import { CHAT_HOME_PATH, chatSessionPath } from '../shared/chat-path.js';
import { baseRef, taskNumberOf } from '../shared/machine-ref.js';
import { readSessionLabel } from '../shared/machines.js';
import type { State } from '../shared/protocol.js';
import { truncateTo } from '../shared/tasks.js';
import { aboutOf } from './push-about.js';
import type { Alert } from './push-track.js';

const TITLE_CHARS = 80;
// What a phone shows of it once opened up; closed it shows two or three lines.
const LEAD_CHARS = 180;
const CONTEXT_CHARS = 180;
// One of several gets a line of its own.
const LINE_CHARS = 90;
const MAX_LINES = 4;
// As much as a push service takes of a topic.
const TOPIC_CHARS = 32;

export interface PushText {
	title: string;
	body: string;
	// The page's own path; the phone's origin goes before it.
	path: string;
	// One notification a session: a newer one takes its place.
	tag: string;
	// Something in it waits for an answer, so it goes ahead of the rest and is kept longer.
	isNeed: boolean;
}

export const TEST_TEXT: PushText = {
	title: 'Notifications work',
	body: 'This is where crew tells you a session needs you.',
	path: CHAT_HOME_PATH,
	tag: 'test',
	isNeed: true,
};

// A task by its workstream and number, as Home names it.
const labelOf = (state: State, ref: string): string => {
	const n = taskNumberOf(ref);
	const label = readSessionLabel(state, baseRef(ref));

	return n === null ? label : `${label}#${n}`;
};

// needs: all that is open now. One of several takes the place of the one before, so it counts the sessions
// that one told of too.
export const toPushText = (state: State, alerts: Alert[], needs: Alert[] = []): PushText | null => {
	const [first, ...others] = alerts;

	if (!first) {
		return null;
	}

	if (others.length === 0) {
		const isFinished = first.kind === 'finished';
		// Cut in the name, so what it says of it always shows.
		const label = truncateTo(labelOf(state, first.ref), TITLE_CHARS);
		const { lead, context } = aboutOf(state, first);

		return {
			title: `${label} ${isFinished ? 'finished' : 'needs you'}`,
			body: [truncateTo(lead, LEAD_CHARS), context && truncateTo(context, CONTEXT_CHARS)]
				.filter(Boolean)
				.join('\n'),
			path: chatSessionPath(first.ref),
			tag: first.ref,
			isNeed: !isFinished,
		};
	}

	const all = new Map(alerts.map((alert) => [alert.ref, alert]));

	for (const need of needs) {
		if (!all.has(need.ref)) {
			all.set(need.ref, need);
		}
	}

	// What waits goes first: only the first few are named.
	const listed = [...all.values()].toSorted(
		(a, b) => Number(a.kind === 'finished') - Number(b.kind === 'finished'),
	);
	// All of them when they fit, else the last line counts the rest.
	const shown = listed.length > MAX_LINES ? listed.slice(0, MAX_LINES - 1) : listed;
	const lines = shown.map((alert) =>
		truncateTo(`${labelOf(state, alert.ref)}: ${aboutOf(state, alert).lead}`, LINE_CHARS),
	);
	const more = listed.length - shown.length;
	const needing = listed.filter(({ kind }) => kind !== 'finished').length;
	const title =
		needing === listed.length
			? `${needing} sessions need you`
			: needing === 0
				? `${listed.length} sessions finished`
				: `${needing} ${needing === 1 ? 'session needs' : 'sessions need'} you, ${listed.length - needing} finished`;

	return {
		title,
		body: [...lines, ...(more > 0 ? [`and ${more} more`] : [])].join('\n'),
		path: CHAT_HOME_PATH,
		tag: 'several',
		isNeed: needing > 0,
	};
};

// Safari shows this itself and opens `navigate` (Declarative Web Push, which 8030 marks); any other
// browser hands it to push-worker.js, which does the same.
export const toPayload = ({ title, body, path, tag }: PushText, origin: string): string =>
	JSON.stringify({
		web_push: 8030,
		notification: { title, body, navigate: `${origin}${path}`, tag },
	});

// The push service reads a topic, so it gets no session's name; the key keeps it from being guessed.
export const toTopic = (tag: string, key: string): string =>
	createHmac('sha256', key).update(tag).digest('base64url').slice(0, TOPIC_CHARS);
