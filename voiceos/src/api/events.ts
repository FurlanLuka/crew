// The chat API's change events: what changed between two States, as small id-only events. Read off
// the States, never off the input that changed them, so every way a session changes (a page, a session,
// a remote's report) is heard the same. Each record is skipped while its reference is unchanged;
// one a poll rebuilds (sessions, tasks, servers, tools) is then compared by content, so a listing
// that says the same is no event. Pure.
import { isRemoteSetupRef, toTaskRef } from '../shared/machine-ref.js';
import type { Session, State } from '../shared/protocol.js';
import { listActiveRefs } from '../shared/active.js';
import { isAskOf, readStatus } from './read.js';
import type { ApiEvent } from './schema.js';

const keysOf = (...records: Record<string, unknown>[]): Set<string> =>
	new Set(records.flatMap((record) => Object.keys(record)));

// Everything else a session's read shows that lives outside its Session.
const isSessionAroundChanged = (prev: State, next: State, ref: string): boolean =>
	prev.names[ref] !== next.names[ref] ||
	prev.colors[ref] !== next.colors[ref] ||
	prev.modes[ref] !== next.modes[ref] ||
	prev.attachments[ref] !== next.attachments[ref] ||
	prev.active.includes(ref) !== next.active.includes(ref);

// What only the conversation is: a reply streaming in (its draft) or a line added (its stream). A
// change to these alone is session_streamed, so a client refetches the conversation, not the rest.
const STREAM_FIELDS = new Set<keyof Session>(['draft', 'stream']);

type SessionChange = 'none' | 'streamed' | 'changed';

// Every worktree listing rebuilds each session with the same facts: field by field, so a poll is not
// a change. The stream is compared by identity alone: it is the big field, and replaced only when
// an item comes.
const readSessionChange = (before: Session, after: Session): SessionChange => {
	if (before === after) {
		return 'none';
	}

	const fields = new Set([...Object.keys(before), ...Object.keys(after)]) as Set<keyof Session>;
	let change: SessionChange = 'none';

	for (const field of fields) {
		if (before[field] === after[field]) {
			continue;
		}

		if (field !== 'stream' && JSON.stringify(before[field]) === JSON.stringify(after[field])) {
			continue;
		}

		if (!STREAM_FIELDS.has(field)) {
			return 'changed';
		}

		change = 'streamed';
	}

	return change;
};

const diffSessions = (prev: State, next: State, events: ApiEvent[]): void => {
	for (const ref of keysOf(prev.sessions, next.sessions)) {
		const before = prev.sessions[ref];
		const after = next.sessions[ref];

		if (!before && after) {
			events.push({ type: 'session_added', ref });
		} else if (before && !after) {
			events.push({ type: 'session_removed', ref });
		} else if (before && after) {
			const change = isSessionAroundChanged(prev, next, ref)
				? 'changed'
				: readSessionChange(before, after);

			if (change !== 'none') {
				events.push({ type: change === 'changed' ? 'session_changed' : 'session_streamed', ref });
			}
		}
	}
};

const touchSession = (next: State, ref: string, events: ApiEvent[]): void => {
	if (next.sessions[ref]) {
		events.push({ type: 'session_changed', ref });
	}
};

const diffAsks = (prev: State, next: State, events: ApiEvent[]): void => {
	if (prev.asks === next.asks) {
		return;
	}

	const before = new Map(prev.asks.map((ask) => [ask.id, ask]));
	const after = new Map(next.asks.map((ask) => [ask.id, ask]));

	for (const ask of next.asks) {
		const earlier = before.get(ask.id);

		if (!earlier) {
			events.push({ type: 'ask_opened', askId: ask.id, ref: ask.ref });
		}

		if (earlier !== ask) {
			touchSession(next, ask.ref, events);

			if (ask.kind === 'secret') {
				touchSession(next, ask.to, events);
			}
		}
	}

	for (const ask of prev.asks) {
		if (!after.has(ask.id)) {
			events.push({ type: 'ask_answered', askId: ask.id, ref: ask.ref });

			for (const ref of Object.keys(next.sessions).filter((key) => isAskOf(ask, key))) {
				touchSession(next, ref, events);
			}
		}
	}
};

const diffDenials = (prev: State, next: State, events: ApiEvent[]): void => {
	if (prev.denials === next.denials) {
		return;
	}

	const before = new Set(prev.denials.map((denial) => denial.id));
	const after = new Set(next.denials.map((denial) => denial.id));

	for (const denial of next.denials.filter(({ id }) => !before.has(id))) {
		events.push({ type: 'denial_opened', denialId: denial.id, ref: denial.ref });
		touchSession(next, denial.ref, events);
	}

	for (const denial of prev.denials.filter(({ id }) => !after.has(id))) {
		events.push({ type: 'denial_closed', denialId: denial.id, ref: denial.ref });
		touchSession(next, denial.ref, events);
	}
};

// Every listing replaces the arrays, changed or not: a task counts as changed only when what crew
// says of it did.
const diffTasks = (prev: State, next: State, events: ApiEvent[]): void => {
	if (prev.tasks === next.tasks) {
		return;
	}

	for (const workstream of keysOf(prev.tasks, next.tasks)) {
		const before = new Map((prev.tasks[workstream] ?? []).map((task) => [task.n, task]));
		const after = new Map((next.tasks[workstream] ?? []).map((task) => [task.n, task]));

		for (const n of new Set([...before.keys(), ...after.keys()])) {
			if (JSON.stringify(before.get(n)) !== JSON.stringify(after.get(n))) {
				events.push({ type: 'task_changed', ref: toTaskRef(workstream, n), workstream });
			}
		}
	}
};

const diffServers = (prev: State, next: State, events: ApiEvent[]): void => {
	if (prev.devServers === next.devServers && prev.devStarting === next.devStarting) {
		return;
	}

	const workstreams = new Set([
		...keysOf(prev.devServers, next.devServers),
		...prev.devStarting,
		...next.devStarting,
	]);

	for (const workstream of workstreams) {
		const isStartingChanged =
			prev.devStarting.includes(workstream) !== next.devStarting.includes(workstream);
		const isListChanged =
			JSON.stringify(prev.devServers[workstream]) !== JSON.stringify(next.devServers[workstream]);

		if (isStartingChanged || isListChanged) {
			events.push({ type: 'server_changed', workstream });
		}
	}
};

const diffTools = (prev: State, next: State, events: ApiEvent[]): void => {
	if (prev.tools === next.tools) {
		return;
	}

	const before = new Map(prev.tools.map((tool) => [tool.id, JSON.stringify(tool)]));
	const after = new Map(next.tools.map((tool) => [tool.id, JSON.stringify(tool)]));

	for (const id of new Set([...before.keys(), ...after.keys()])) {
		if (before.get(id) !== after.get(id)) {
			events.push({ type: 'tool_changed', id });
		}
	}
};

const diffMachines = (prev: State, next: State, events: ApiEvent[]): void => {
	if (prev.machines === next.machines) {
		return;
	}

	for (const id of keysOf(prev.machines, next.machines)) {
		if (prev.machines[id] !== next.machines[id]) {
			events.push({ type: 'machine_changed', id });
		}
	}
};

// Its order moves with no session of its own changing: a renamed workstream takes another's place.
const diffActive = (prev: State, next: State, events: ApiEvent[]): void => {
	if (prev.active === next.active) {
		return;
	}

	if (listActiveRefs(prev).join('\n') !== listActiveRefs(next).join('\n')) {
		events.push({ type: 'active_changed' });
	}
};

// Usage is reported again after every turn: only another number is a change.
const diffStatus = (prev: State, next: State, events: ApiEvent[]): void => {
	if (prev.limits === next.limits && prev.machineNotice === next.machineNotice) {
		return;
	}

	if (JSON.stringify(readStatus(prev)) !== JSON.stringify(readStatus(next))) {
		events.push({ type: 'status_changed' });
	}
};

const eventKey = (event: ApiEvent): string => JSON.stringify(event);

// Each event once, in the order first seen. A session changed is refetched whole, so its streamed
// event in the same batch says nothing more.
export const dedupeEvents = (events: ApiEvent[]): ApiEvent[] => {
	const seen = new Set<string>();
	const changed = new Set(
		events.flatMap((event) => (event.type === 'session_changed' ? [event.ref] : [])),
	);

	return events.filter((event) => {
		const key = eventKey(event);

		if (seen.has(key) || (event.type === 'session_streamed' && changed.has(event.ref))) {
			return false;
		}

		seen.add(key);

		return true;
	});
};

export const diffStates = (prev: State, next: State): ApiEvent[] => {
	if (prev === next) {
		return [];
	}

	const events: ApiEvent[] = [];

	diffSessions(prev, next, events);
	diffAsks(prev, next, events);
	diffDenials(prev, next, events);
	diffTasks(prev, next, events);
	diffServers(prev, next, events);
	diffTools(prev, next, events);
	diffMachines(prev, next, events);
	diffActive(prev, next, events);
	diffStatus(prev, next, events);

	return dedupeEvents(events).filter((event) => !('ref' in event) || !isRemoteSetupRef(event.ref));
};
