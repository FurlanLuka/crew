import type { CrewAdapter } from '../crew/adapter.js';
import type { DevServer } from '../shared/protocol.js';
import type { Effect } from '../state/reducer.js';
import type { Store } from '../state/store.js';
import { createLogger } from '../log.js';
import { machineOf } from '../shared/machine-ref.js';
import { buildFallbackFixPrompt, toServers, type RouteRow } from './servers.js';

const log = createLogger('dev');
const FIX_PROMPT_TIMEOUT_MS = 20_000;

export type DevCrew = Pick<
	CrewAdapter,
	'runDev' | 'checkServers' | 'readDevRoutes' | 'readFixPrompt'
>;

export interface DevWatchOptions {
	store: Store;
	crew: DevCrew;
	fixPromptTimeoutMs?: number;
	// One watch per machine: which refs are its own (default: this Mac's), and whether that machine
	// can be asked now. A machine out of reach clears nothing.
	isMine?: (ref: string) => boolean;
	isAvailable?: () => boolean;
}

export class DevWatch {
	// A look already under way answers a second one too.
	private looking: Promise<void> | null = null;

	constructor(private options: DevWatchOptions) {}

	private isMine(ref: string): boolean {
		return (this.options.isMine ?? ((candidate) => machineOf(candidate) === null))(ref);
	}

	handle = async (effect: Effect): Promise<void> => {
		if ((effect.type === 'dev' || effect.type === 'fix_dev') && !this.isMine(effect.ref)) {
			return;
		}

		if (effect.type === 'dev') {
			return this.run(effect.ref, effect.action);
		}

		if (effect.type === 'fix_dev') {
			return this.fix(effect.ref, effect.servers);
		}
	};

	monitor(): Promise<void> {
		this.looking ??= this.lookAll().finally(() => {
			this.looking = null;
		});

		return this.looking;
	}

	private async loadRoutes(): Promise<RouteRow[] | null> {
		try {
			return await this.options.crew.readDevRoutes();
		} catch (error) {
			log.warn('dev status failed', { error: String(error) });

			return null;
		}
	}

	private async lookAll(): Promise<void> {
		const { store, crew } = this.options;

		if (this.options.isAvailable && !this.options.isAvailable()) {
			return;
		}

		const routes = await this.loadRoutes();

		if (routes === null) {
			return;
		}

		const running = new Set(
			routes.map((route) => route.worktree).filter((ref) => store.state.sessions[ref]),
		);

		for (const ref of Object.keys(store.state.devServers)) {
			if (this.isMine(ref) && !running.has(ref) && !store.state.devStarting.includes(ref)) {
				store.dispatch({ type: 'dev_servers', ref, servers: [], isSettled: true });
			}
		}

		for (const ref of running) {
			if (store.state.devStarting.includes(ref)) {
				continue;
			}

			try {
				const servers = toServers({ ref, rows: await crew.checkServers(ref), routes });

				store.dispatch({ type: 'dev_servers', ref, servers, isSettled: false });
			} catch (error) {
				log.warn('dev check failed', { ref, error: String(error) });
			}
		}
	}

	private async run(ref: string, action: 'start' | 'stop' | 'restart'): Promise<void> {
		const { store, crew } = this.options;

		log.info('dev', { ref, action });

		if (action === 'stop') {
			try {
				await crew.runDev(ref, 'stop');
			} catch (error) {
				log.warn('dev stop failed', { ref, error: String(error) });
				this.notice(ref, 'Could not stop the dev servers.');
			}

			return;
		}

		if (action === 'start') {
			const servers = store.state.devServers[ref] ?? [];

			// Already up, or already known to be failing: the page shows which, a restart is its own request.
			if (servers.length > 0) {
				this.settle(ref);

				return;
			}
		}

		try {
			await crew.runDev(ref, action);
		} catch (error) {
			log.warn('dev start failed', { ref, action, error: String(error) });
			this.settle(ref);
			this.notice(
				ref,
				`The dev servers did not ${action}. crew said: ${String(error).slice(0, 120)}`,
			);

			return;
		}

		const servers = await this.look(ref);

		log.info('dev verdict', {
			ref,
			states: servers.map((server) => `${server.name}:${server.state}`),
		});
	}

	private async look(ref: string): Promise<DevServer[]> {
		const { store, crew } = this.options;

		try {
			// Waits for every server's verdict; crew gives up after a minute.
			const rows = await crew.checkServers(ref, { wait: true });
			const servers = toServers({ ref, rows, routes: await crew.readDevRoutes().catch(() => []) });

			store.dispatch({ type: 'dev_servers', ref, servers, isSettled: true });

			return servers;
		} catch (error) {
			log.warn('dev check failed', { ref, error: String(error) });
			this.settle(ref);

			return [];
		}
	}

	private async loadFixPrompt(ref: string): Promise<string> {
		const { store, crew } = this.options;

		try {
			return await crew.readFixPrompt(
				ref,
				this.options.fixPromptTimeoutMs ?? FIX_PROMPT_TIMEOUT_MS,
			);
		} catch (error) {
			log.warn('crew fix prompt unavailable, using the evidence at hand', {
				ref,
				error: String(error),
			});

			return buildFallbackFixPrompt({ ref, servers: store.state.devServers[ref] ?? [] });
		}
	}

	private async fix(ref: string, failing: string[]): Promise<void> {
		const { store } = this.options;
		const prompt = await this.loadFixPrompt(ref);
		const status = store.state.sessions[ref]?.status;

		store.dispatch({ type: 'send', ref, text: prompt });
		log.info('dev fix sent', { ref, failing, status });
	}

	private settle(ref: string): void {
		const { store } = this.options;

		store.dispatch({
			type: 'dev_servers',
			ref,
			servers: store.state.devServers[ref] ?? [],
			isSettled: true,
		});
	}

	// Only what the page would not show otherwise: a crew command that failed.
	private notice(ref: string, text: string): void {
		this.options.store.dispatch({ type: 'session_notice', ref, text });
	}
}
