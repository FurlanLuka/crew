// What the tab can do here, from crew's own API (the page's sign-in): the voice keys not set, and
// whether this is a phone's own sign-in.
import { useCallback, useEffect, useRef, useState } from 'react';
import { type ApiOsConfig, osConfigSchema } from '../../api/schema.js';
import type { OsClient } from './client.js';

export type OsConfigState =
	| { status: 'loading' }
	| { status: 'error'; message: string }
	| { status: 'ready'; config: ApiOsConfig };

export const toConfigState = (config: ApiOsConfig): OsConfigState => ({ status: 'ready', config });

// What a failed read means: crew's server out of reach (a read that never reached it has no code of
// its own), or what it said.
export const readConfigFailure = (error: unknown): OsConfigState => ({
	status: 'error',
	message:
		(error as { code?: string } | null)?.code === undefined
			? "Can't reach crew's server. Run crew in a terminal."
			: error instanceof Error
				? error.message
				: 'not read',
});

// Once open the tab stays open: a later read that fails changes nothing, one that says something new
// (a key saved) does, and the same answer keeps its identity so nothing draws again.
export const nextConfigState = (current: OsConfigState, read: OsConfigState): OsConfigState =>
	current.status === 'ready' &&
	(read.status !== 'ready' || JSON.stringify(read.config) === JSON.stringify(current.config))
		? current
		: read;

export interface OsConfigReader {
	state: OsConfigState;
	// crew's server runs another build than the one this page came from.
	isOutdated: boolean;
	// Read again now: a key was just saved here.
	refresh: () => void;
}

export const useOsConfig = (client: OsClient): OsConfigReader => {
	const [state, setState] = useState<OsConfigState>({ status: 'loading' });
	const [isOutdated, setIsOutdated] = useState(false);
	const readCount = useRef(0);
	// The build of the first answer: the page was just served by it.
	const openedOn = useRef<string | null>(null);

	const refresh = useCallback(() => {
		readCount.current += 1;
		const count = readCount.current;

		void client
			.read('/os', osConfigSchema)
			.then(toConfigState, readConfigFailure)
			.then((read) => {
				if (count !== readCount.current) {
					return;
				}

				if (read.status === 'ready') {
					openedOn.current ??= read.config.version;
					setIsOutdated(read.config.version !== openedOn.current);
				}

				setState((current) => nextConfigState(current, read));
			});
	}, [client]);

	// Read again whenever the page comes back into view: a key saved in another tab or with crew
	// server keys set reaches the tab without a reload.
	useEffect(() => {
		const onVisible = () => {
			if (document.visibilityState === 'visible') {
				refresh();
			}
		};

		refresh();
		window.addEventListener('focus', onVisible);
		document.addEventListener('visibilitychange', onVisible);

		return () => {
			readCount.current += 1;
			window.removeEventListener('focus', onVisible);
			document.removeEventListener('visibilitychange', onVisible);
		};
	}, [refresh]);

	return { state, isOutdated, refresh };
};
