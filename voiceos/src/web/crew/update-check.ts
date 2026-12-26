// The last answer about a newer crew, kept for the page: crew asks its release page each time, so one
// answer serves for an hour. The Updates card leaves its own here, and an update forgets it, so nothing
// says a release is out that was just installed.
import { isCheckFresh, type UpdateCheck } from './settings.js';

type Listener = (check: UpdateCheck | null) => void;

let last: { at: number; check: UpdateCheck } | null = null;
const listeners = new Set<Listener>();

const tell = (): void => {
	for (const listen of listeners) {
		listen(last?.check ?? null);
	}
};

export const readUpdateCheck = (): UpdateCheck | null => last?.check ?? null;

export const needsUpdateCheck = (now = Date.now()): boolean => !isCheckFresh(last, now);

// One that could not reach the release page says only which crew is installed: it replaces what was known
// when that changed, and the next opening asks again.
export const keepUpdateCheck = (check: UpdateCheck, now = Date.now()): void => {
	if (check.error && last?.check.current === check.current) {
		return;
	}

	last = { at: check.error ? Number.NEGATIVE_INFINITY : now, check };
	tell();
};

export const forgetUpdateCheck = (): void => {
	last = null;
	tell();
};

export const watchUpdateCheck = (listen: Listener): (() => void) => {
	listeners.add(listen);

	return () => {
		listeners.delete(listen);
	};
};
