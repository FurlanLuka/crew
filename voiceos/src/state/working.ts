import type { Session } from '../shared/protocol.js';

export const formatAge = (durationMs: number): string => {
	const seconds = Math.max(0, Math.round(durationMs / 1000));

	if (seconds < 60) {
		return `${seconds}s`;
	}

	const minutes = Math.round(seconds / 60);

	if (minutes < 90) {
		return `${minutes}m`;
	}

	const hours = Math.round(minutes / 60);

	return hours < 48 ? `${hours}h` : `${Math.round(hours / 24)}d`;
};

export interface SessionWork {
	requests: string[];
	for: string | null;
	waitingFor: string | null;
}

export const describeWork = (session: Session, now: number): SessionWork => {
	// The "elsewhere" panel's reading of what a session is doing.
	const isBusy =
		session.status === 'running' || session.status === 'starting' || session.status === 'blocked';
	const startedAt = session.requests.at(-1)?.at ?? session.queue[0]?.at ?? null;

	return {
		requests: session.requests.map((request) => request.text),
		for: isBusy && startedAt !== null ? formatAge(now - startedAt) : null,
		waitingFor: session.needsUser ? formatAge(now - session.needsUser.at) : null,
	};
};
