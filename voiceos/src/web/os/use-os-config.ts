// Whether the tab can open: the keys it still needs, from crew's own API (the page's sign-in).
import { useEffect, useState } from 'react';
import { type ApiOsConfig, osConfigSchema } from '../../api/schema.js';
import type { KeyName } from '../keys.js';
import type { OsClient } from './client.js';

export type OsConfigState =
	| { status: 'loading' }
	| { status: 'missing'; keys: KeyName[] }
	| { status: 'error'; message: string }
	| { status: 'ready'; config: ApiOsConfig };

export const toConfigState = (config: ApiOsConfig): OsConfigState =>
	config.missing.length > 0
		? { status: 'missing', keys: config.missing }
		: { status: 'ready', config };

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

export const useOsConfig = (client: OsClient): OsConfigState => {
	const [state, setState] = useState<OsConfigState>({ status: 'loading' });

	// Read again whenever the page comes back into view: a key saved in Settings, in another tab or
	// with crew server keys set, reaches the tab without a reload. Once open it stays open: a read that
	// fails later, or a key taken away, is the session's to say.
	useEffect(() => {
		let isAlive = true;

		const settle = (next: OsConfigState) => {
			if (isAlive) {
				setState((current) => (current.status === 'ready' ? current : next));
			}
		};

		const readConfig = () =>
			client.read('/os', osConfigSchema).then(toConfigState, readConfigFailure).then(settle);

		const onVisible = () => {
			if (document.visibilityState === 'visible') {
				void readConfig();
			}
		};

		void readConfig();
		window.addEventListener('focus', onVisible);
		document.addEventListener('visibilitychange', onVisible);

		return () => {
			isAlive = false;
			window.removeEventListener('focus', onVisible);
			document.removeEventListener('visibilitychange', onVisible);
		};
	}, [client]);

	return state;
};
