// What a phone shows, pure: which session, and what kind of answer it waits for. Never the command, the
// question or the plan: a lock screen is read by whoever is near it.
import { createHmac } from 'node:crypto';
import { CHAT_HOME_PATH, chatSessionPath } from '../shared/chat-path.js';
import { baseRef, taskNumberOf } from '../shared/machine-ref.js';
import { readSessionLabel } from '../shared/machines.js';
import type { State } from '../shared/protocol.js';
import { truncateTo } from '../shared/tasks.js';
import type { Alert, AlertKind } from './push-track.js';

const TITLE_CHARS = 80;
const BODY_CHARS = 160;
// As much as a push service takes of a topic.
const TOPIC_CHARS = 32;

const BODY: Record<AlertKind, string> = {
	permission: 'It asks for permission.',
	question: 'It has a question for you.',
	plan: 'Its plan is ready for you to approve.',
	secret: 'Another session wants a secret from it. Allow or refuse.',
	blocked: 'A call it tried was blocked.',
	reply: 'It stopped to ask you something.',
	stopped: 'Claude stopped with an error. Restart it.',
	task: "The task can't go on without you.",
	finished: 'Open it to read the reply.',
};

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

		return {
			title: `${label} ${isFinished ? 'finished' : 'needs you'}`,
			body: BODY[first.kind],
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

	const listed = [...all.values()];
	const names = listed.map(({ ref }) => labelOf(state, ref)).join(', ');
	const needing = listed.filter(({ kind }) => kind !== 'finished').length;
	const title =
		needing === listed.length
			? `${needing} sessions need you`
			: needing === 0
				? `${listed.length} sessions finished`
				: `${needing} ${needing === 1 ? 'session needs' : 'sessions need'} you, ${listed.length - needing} finished`;

	return {
		title,
		body: truncateTo(names, BODY_CHARS),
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
