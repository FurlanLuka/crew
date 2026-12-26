import type { Args, PaneResult, ToolErrorCode, ToolKind } from '../../shared/os-protocol.js';
import type { LoadedView, Pane } from '../rules/state.js';
import { evictOldest } from '../bounded.js';
import type { BrowserLink, RunToolOutcome } from './browser-link.js';

export const TURN_DEADLINE_MS = 25_000;
const MAX_DEADLINES = 50;

interface TurnDeadlinesOptions {
	now: () => number;
	budgetMs?: number;
}

/** One deadline per turn, fixed at its first tool run: later runs in the same turn get what is left. */
export class TurnDeadlines {
	private readonly now: () => number;
	private readonly budgetMs: number;
	private readonly deadlines = new Map<string, number>();

	constructor({ now, budgetMs }: TurnDeadlinesOptions) {
		this.now = now;
		this.budgetMs = budgetMs ?? TURN_DEADLINE_MS;
	}

	/** The turn's deadline; work outside any turn gets a whole budget of its own. */
	of(turnId: string | null): number {
		if (!turnId) {
			return this.fresh();
		}

		const existing = this.deadlines.get(turnId);

		if (existing !== undefined) {
			return existing;
		}

		const deadline = this.fresh();
		this.deadlines.set(turnId, deadline);
		evictOldest(this.deadlines, MAX_DEADLINES);

		return deadline;
	}

	/** A whole budget from now, whatever the turn has spent. */
	fresh(): number {
		return this.now() + this.budgetMs;
	}
}

export type LoadViewOutcome =
	| ({ ok: true } & LoadedView)
	| { ok: false; code: ToolErrorCode | 'WRONG_KIND'; message: string };

/** How a refreshed pane changes; the session applies it to whatever the state is by then. */
export interface PaneRefresh {
	paneId: string;
	patch: { resultId: string; result: PaneResult; stale: false } | { stale: true };
}

interface PaneLoaderOptions {
	link: Pick<BrowserLink, 'run'>;
	deadlines: TurnDeadlines;
	newResultId: () => string;
	kindOf: (tool: string) => ToolKind | null;
}

interface RunToolParams {
	tool: string;
	args: Args;
	resultId: string;
	turnId: string | null;
	/** Skips the turn's deadline: the refresh after a timed-out write gets its own budget */
	recovery?: boolean;
}

interface LoadViewParams {
	tool: string;
	args: Args;
	turnId: string | null;
}

interface RefreshParams {
	panes: Pane[];
	turnId: string | null;
	/** A fresh time budget: the refresh that shows the truth after a timed-out write must not be cut short */
	recovery?: boolean;
}

/** Runs tools in the browser within each turn's deadline. It never changes the workspace: it says what to change. */
export class PaneLoader {
	private readonly link: Pick<BrowserLink, 'run'>;
	private readonly deadlines: TurnDeadlines;
	private readonly newResultId: () => string;
	private readonly kindOf: (tool: string) => ToolKind | null;

	constructor({ link, deadlines, newResultId, kindOf }: PaneLoaderOptions) {
		this.link = link;
		this.deadlines = deadlines;
		this.newResultId = newResultId;
		this.kindOf = kindOf;
	}

	runTool({
		tool,
		args,
		resultId,
		turnId,
		recovery = false,
	}: RunToolParams): Promise<RunToolOutcome> {
		const deadline = recovery ? this.deadlines.fresh() : this.deadlines.of(turnId);

		return this.link.run({ tool, args, resultId, turnId, deadline });
	}

	/** Loads a view; a search with one match opens the profile instead. Redirects never chain. */
	async loadView({ tool, args, turnId }: LoadViewParams): Promise<LoadViewOutcome> {
		const resultId = this.newResultId();
		const out = await this.runTool({ tool, args, resultId, turnId });

		if (!out.ok) {
			return { ok: false, code: out.code, message: out.message };
		}

		if (out.result.kind !== 'view') {
			return { ok: false, code: 'WRONG_KIND', message: `${tool} is not a view` };
		}

		const { redirect } = out.result.result;

		if (redirect && this.kindOf(redirect.tool) === 'view') {
			const next = this.newResultId();
			const again = await this.runTool({
				tool: redirect.tool,
				args: redirect.args,
				resultId: next,
				turnId,
			});

			if (again.ok && again.result.kind === 'view') {
				return {
					ok: true,
					tool: redirect.tool,
					args: redirect.args,
					resultId: next,
					result: again.result.result,
				};
			}
		}

		return { ok: true, tool, args, resultId, result: out.result.result };
	}

	/** Re-runs panes in place, all at once; one that fails is marked stale rather than left showing old data. */
	async refresh({ panes, turnId, recovery = false }: RefreshParams): Promise<PaneRefresh[]> {
		return Promise.all(
			panes.map(async (pane): Promise<PaneRefresh> => {
				const resultId = this.newResultId();
				const out = await this.runTool({
					tool: pane.tool,
					args: pane.args,
					resultId,
					turnId,
					recovery,
				});

				return out.ok && out.result.kind === 'view'
					? { paneId: pane.id, patch: { resultId, result: out.result.result, stale: false } }
					: { paneId: pane.id, patch: { stale: true } };
			}),
		);
	}
}
