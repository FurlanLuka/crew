// What a phone shows, pure: which session, and what kind of answer it waits for. Never the command, the
// question or the plan: a lock screen is read by whoever is near it.
import { createHmac } from 'node:crypto';
import { CHAT_HOME_PATH, sessionPath } from '../shared/chat-path.js';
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
	secret: 'Another session asks for a secret it holds.',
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
}

export const TEST_TEXT: PushText = {
	title: 'Notifications work',
	body: "You'll hear here when a session needs you.",
	path: CHAT_HOME_PATH,
	tag: 'test',
};

// A task by its workstream and number, as Home names it.
const labelOf = (state: State, ref: string): string => {
	const n = taskNumberOf(ref);
	const label = readSessionLabel(state, baseRef(ref));

	return n === null ? label : `${label}#${n}`;
};

export const toPushText = (state: State, alerts: Alert[]): PushText | null => {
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
			path: sessionPath(first.ref),
			tag: first.ref,
		};
	}

	const names = alerts.map(({ ref }) => labelOf(state, ref)).join(', ');
	const needing = alerts.filter(({ kind }) => kind !== 'finished').length;
	const title =
		needing === alerts.length
			? `${needing} sessions need you`
			: needing === 0
				? `${alerts.length} sessions finished`
				: `${needing} ${needing === 1 ? 'session needs' : 'sessions need'} you, ${alerts.length - needing} finished`;

	return { title, body: truncateTo(names, BODY_CHARS), path: CHAT_HOME_PATH, tag: 'several' };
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
