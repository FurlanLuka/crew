// Where the tab's session server is and its browser key, from crew's own API (the page's sign-in).
import { useEffect, useState } from 'react';
import { type ApiGenuiConfig, genuiConfigSchema } from '../../api/schema.js';
import type { OsClient } from './client.js';

export type GenuiState =
	| { status: 'loading' }
	| { status: 'off' }
	| { status: 'error'; message: string }
	| { status: 'ready'; config: ApiGenuiConfig };

// What a failed read means, pure: no key, or crew's server out of reach (a read that never reached
// it has no code of its own), or what it said.
export const readGenuiState = (error: unknown): GenuiState => {
	const code = (error as { code?: string } | null)?.code;

	if (code === 'GENUI_OFF') {
		return { status: 'off' };
	}

	return {
		status: 'error',
		message:
			code === undefined
				? "Can't reach crew's server. Run crew in a terminal."
				: error instanceof Error
					? error.message
					: 'not read',
	};
};

export const sameConfig = (a: ApiGenuiConfig, b: ApiGenuiConfig): boolean =>
	a.url === b.url && a.token === b.token && a.canSimulate === b.canSimulate;

export const useGenuiConfig = (client: OsClient): GenuiState => {
	const [state, setState] = useState<GenuiState>({ status: 'loading' });

	// Read again whenever the page comes back into view: a key saved in Settings, in another tab or
	// with crew server keys set, reaches the tab without a reload. The same config keeps its object.
	useEffect(() => {
		let isAlive = true;
		const readConfig = () =>
			client.read('/genui', genuiConfigSchema).then(
				(config) =>
					isAlive &&
					setState((current) =>
						current.status === 'ready' && sameConfig(current.config, config)
							? current
							: { status: 'ready', config },
					),
				(error: unknown) => isAlive && setState(readGenuiState(error)),
			);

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
