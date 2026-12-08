import type { CrewAdapter } from '../crew/adapter.js';
import { isActive } from '../shared/active.js';
import type { DevServer } from '../shared/protocol.js';
import type { Effect } from '../state/reducer.js';
import type { Store } from '../state/store.js';
import { createLogger } from '../log.js';
import { machineOf } from '../shared/machine-ref.js';
import {
	confirmServersDown,
	buildFallbackFixPrompt,
	decideStartReply,
	toServers,
	listFailingNames,
	type RouteRow,
	type Suspect,
} from './servers.js';

const log = createLogger('dev');
const FIX_PROMPT_TIMEOUT_MS = 20_000;

export type DevCrew = Pick<
	CrewAdapter,
	'runDev' | 'checkServers' | 'readDevRoutes' | 'readFixPrompt'
>;

export interface DevWatchOptions {
	store: Store;
	crew: DevCrew;
	now?: () => number;
	fixPromptTimeoutMs?: number;
	// One watch per machine: which refs are its own (default: this Mac's), and whether that machine
	// can be asked now. A machine out of reach clears nothing and announces no crash.
	isMine?: (ref: string) => boolean;
	isAvailable?: () => boolean;
}

export class DevWatch {
	private now: () => number;
	// A second look started while one runs would read the same "before" and announce a crash twice.
	private looking: Promise<void> | null = null;
	// Per worktree, servers that looked down and are not announced yet.
	private suspects = new Map<string, Suspect[]>();

	constructor(private options: DevWatchOptions) {
		this.now = options.now ?? Date.now;
	}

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
				const previous = store.state.devServers[ref];
				const servers = toServers({ ref, rows: await crew.checkServers(ref), routes });

				store.dispatch({ type: 'dev_servers', ref, servers, isSettled: false });

				const { announce, suspects } = confirmServersDown({
					suspects: this.suspects.get(ref) ?? [],
					previous,
					next: servers,
					now: this.now(),
				});

				this.suspects.set(ref, suspects);

				if (suspects.length > 0) {
					log.info('dev server looks down, checking again', {
						ref,
						suspects: suspects.map((suspect) => suspect.name),
					});
				}

				if (announce.length > 0) {
					log.warn('dev server went down', { ref, died: announce });
					this.offer(ref, announce);
				}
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
			const startReply = decideStartReply(store.state.devServers[ref]);

			if (startReply.kind === 'up') {
				this.settle(ref);

				return;
			}

			if (startReply.kind === 'failing') {
				this.settle(ref);
				this.offer(ref, startReply.servers);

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
		const failing = listFailingNames(servers);

		log.info('dev verdict', {
			ref,
			states: servers.map((server) => `${server.name}:${server.state}`),
		});

		if (failing.length > 0) {
			this.offer(ref, failing);
		}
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

	// An inactive session's servers run on (crew owns them), and Voice OS offers no fix for them.
	private offer(ref: string, servers: string[]): void {
		if (!isActive(this.options.store.state, ref)) {
			return;
		}

		this.options.store.dispatch({ type: 'dev_offer', offer: { ref, servers, at: this.now() } });
	}

	// Only what the page would not show otherwise: a crew command that failed.
	private notice(ref: string, text: string): void {
		this.options.store.dispatch({ type: 'session_notice', ref, text });
	}
}
