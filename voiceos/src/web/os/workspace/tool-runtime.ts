import {
	type ActionSpec,
	type Args,
	type ClientMessage,
	type Json,
	type Manifest,
	type PaneResult,
	type ReportedPane,
	reportedPaneSchema,
	type ServerMessage,
	type ToolRunResult,
	toolRunResultSchema,
} from '../../../shared/os-protocol.js';
import type { AnyTool, AnyViewTool } from './define-tool.js';

export interface CachedResult {
	tool: string;
	fields: unknown;
	data: unknown;
}

type ToolResultMessage = Extract<ClientMessage, { type: 'tool_result' }>;
type RunToolMessage = Extract<ServerMessage, { type: 'run_tool' }>;

interface ToolRuntimeOptions<Api> {
	tools: readonly AnyTool<Api>[];
	roots: readonly ActionSpec[];
	api: Api;
	/** Told of each tool the server ran here, once it is done: the turn log names them */
	onToolRun?: (tool: string) => void;
}

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

/** Null means "cleared" on the wire; zod treats a missing key as unset. */
const withoutNulls = (args: Args): Record<string, Json> =>
	Object.fromEntries(Object.entries(args).filter(([, v]) => v !== null));

/**
 * Runs tools when the server asks, against the API with the browser's own auth. Keeps the full data here,
 * keyed by result id, and hands the server only what it needs to decide the next turn.
 */
export class ToolRuntime<Api> {
	private readonly tools: Map<string, AnyTool<Api>>;
	private readonly roots: readonly ActionSpec[];
	private readonly api: Api;
	private readonly onToolRun: (tool: string) => void;
	private readonly cache = new Map<string, CachedResult>();

	constructor({ tools, roots, api, onToolRun = () => undefined }: ToolRuntimeOptions<Api>) {
		this.tools = new Map(tools.map((t) => [t.name, t]));
		this.roots = roots;
		this.api = api;
		this.onToolRun = onToolRun;
	}

	manifest(): Manifest {
		return {
			tools: [...this.tools.values()].map((t) => ({
				name: t.name,
				kind: t.kind,
				...(t.kind === 'view' && t.slot ? { slot: t.slot } : {}),
			})),
			roots: [...this.roots],
		};
	}

	viewTool(name: string): AnyViewTool<Api> | undefined {
		const tool = this.tools.get(name);

		return tool?.kind === 'view' ? tool : undefined;
	}

	cached(resultId: string): CachedResult | undefined {
		return this.cache.get(resultId);
	}

	/**
	 * A pane fetched for itself: its fresh data replaces what its load brought. Refused (false) when the result
	 * is gone, or when the tool can't describe that data: the screen never shows what voice can't be told about.
	 */
	report(resultId: string, data: unknown): boolean {
		const cached = this.cache.get(resultId);
		const reported = cached ? { ...cached, data } : undefined;

		if (!reported || !this.described(reported)) {
			return false;
		}

		this.cache.set(resultId, reported);

		return true;
	}

	/**
	 * A result described again from the data it holds now, as the server should read it. Never a redirect: only
	 * a load may send the pane somewhere else. Null when the result is gone.
	 */
	describe(resultId: string): ReportedPane['result'] | null {
		const cached = this.cache.get(resultId);

		return cached ? this.described(cached) : null;
	}

	private described(cached: CachedResult): ReportedPane['result'] | null {
		const tool = this.viewTool(cached.tool);

		if (!tool) {
			return null;
		}

		try {
			const checked = reportedPaneSchema.shape.result.safeParse(
				this.paneResult(tool, cached.fields, cached.data),
			);

			if (!checked.success) {
				console.error('[voice-os] reported data refused', tool.name, checked.error.issues.length);

				return null;
			}

			return checked.data;
		} catch (error) {
			console.error('[voice-os] reported data could not be described', tool.name, error);

			return null;
		}
	}

	/** The server lists what it can still show; everything else is let go. */
	retain(resultIds: string[]): void {
		const keep = new Set(resultIds);

		for (const id of this.cache.keys()) {
			if (!keep.has(id)) {
				this.cache.delete(id);
			}
		}
	}

	async run(message: RunToolMessage): Promise<ToolResultMessage> {
		const reply = (outcome: ToolResultMessage['outcome']): ToolResultMessage => ({
			type: 'tool_result',
			requestId: message.requestId,
			outcome,
		});
		const tool = this.tools.get(message.tool);

		if (!tool) {
			return reply({ ok: false, error: { code: 'UNKNOWN_TOOL', message: message.tool } });
		}

		const parsed = tool.fields.safeParse(withoutNulls(message.args));

		if (!parsed.success) {
			return reply({ ok: false, error: { code: 'INVALID_ARGS', message: parsed.error.message } });
		}

		try {
			const result = await this.execute({
				tool,
				fields: parsed.data,
				resultId: message.resultId,
			});
			const checked = toolRunResultSchema.safeParse(result);

			// A tool's bug, said here: the server would refuse the whole frame and the turn would only time out
			if (!checked.success) {
				this.cache.delete(message.resultId);
				console.error('[voice-os] tool result refused', tool.name, checked.error.message);

				return reply({
					ok: false,
					error: { code: 'INVALID_RESULT', message: checked.error.message },
				});
			}

			this.onToolRun(tool.name);

			return reply({ ok: true, result: checked.data });
		} catch (error) {
			console.warn('[voice-os] tool failed', tool.name, error);
			this.onToolRun(tool.name);

			return reply({
				ok: false,
				error: { code: 'LOAD_FAILED', message: messageOf(error) },
			});
		}
	}

	private async execute({
		tool,
		fields,
		resultId,
	}: {
		tool: AnyTool<Api>;
		fields: Record<string, unknown>;
		resultId: string;
	}): Promise<ToolRunResult> {
		if (tool.kind === 'mutation') {
			return { kind: 'mutation', result: await tool.run({ fields, api: this.api }) };
		}

		const data = await tool.load({ fields, api: this.api });
		this.cache.set(resultId, { tool: tool.name, fields, data });

		return { kind: 'view', result: this.paneResult(tool, fields, data) };
	}

	private paneResult(tool: AnyViewTool<Api>, fields: unknown, data: unknown): PaneResult {
		const ctx = { fields: fields as Record<string, unknown>, data };
		const {
			title,
			spokenTitle,
			subtitle,
			summary,
			speech,
			context,
			entities,
			text,
			observed,
			isAlone,
		} = tool.describe(ctx);
		const redirect = tool.redirect?.(ctx);

		return {
			title,
			spokenTitle,
			subtitle,
			summary,
			speech,
			size: tool.size,
			context,
			entities,
			actions: tool.actions(ctx),
			...(redirect ? { redirect } : {}),
			...(text ? { text } : {}),
			...(observed ? { observed } : {}),
			...(isAlone ? { isAlone } : {}),
		};
	}
}
