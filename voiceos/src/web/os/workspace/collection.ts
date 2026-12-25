import type { Entity } from '../../../shared/os-protocol.js';
import {
	action,
	defineTool,
	type Fields,
	type MaybeAction,
	type Target,
	type ToolOptions,
	type ViewTool,
} from './define-tool.js';

/** The rows of a list, so "open the third one", "Chen Wu, not Chen Wei" and "this one" work without code. */
export interface Rows<D, R> {
	items: (data: D) => R[];
	id: (row: R) => string;
	/** How a row is said: "Kofi Mensah". Also its open chip ("Open Kofi Mensah") and how a confirmation names it */
	label: (row: R, index: number) => string;
	/** Words for matching only that tell rows apart: "row 3". A request is matched against "Kofi Mensah (row 3)" */
	hint?: (row: R, index: number) => string;
	/** The line voice reads for a row; defaults to its label with its hint */
	line?: (row: R, index: number) => string;
	/** What opening a row shows; rows without it can't be opened */
	open?: (row: R) => Target | null;
	/** Where an opened row goes; default beside the list */
	placement?: 'beside' | 'new';
	/** How many of the first rows show as chips; default 2 */
	suggest?: number;
	/** Rows past this many aren't named to voice; default all */
	limit?: number;
}

export interface CollectionOptions<F extends Fields, D, R, Api> extends ToolOptions<F, D, Api> {
	rows: Rows<D, R>;
}

/** A row as a request is matched against it: its label, then its hint. */
const jevLabelOf = <D, R>(rows: Rows<D, R>, row: R, index: number): string => {
	const hint = rows.hint?.(row, index);

	return hint ? `${rows.label(row, index)} (${hint})` : rows.label(row, index);
};

const entityOf = <D, R>(rows: Rows<D, R>, row: R, index: number): Entity => {
	const label = jevLabelOf(rows, row, index);
	const spoken = rows.label(row, index);

	return { id: rows.id(row), label, ...(label === spoken ? {} : { spoken }) };
};

/**
 * A list of things: generates the entities, the open actions and the rows voice reads; the tool adds only
 * what is particular to it.
 */
export const defineCollection = <F extends Fields, D, R, Api>({
	rows,
	describe,
	actions,
	...tool
}: CollectionOptions<F, D, R, Api>): ViewTool<F, D, Api> => {
	const named = (data: D) => rows.items(data).slice(0, rows.limit);

	return defineTool<F, D, Api>({
		...tool,
		describe: (ctx) => {
			const own = describe(ctx);
			const items = named(ctx.data);

			return {
				...own,
				context: {
					...own.context,
					rows:
						own.context.rows ??
						items.map((r, i) => (rows.line ? rows.line(r, i) : jevLabelOf(rows, r, i))),
				},
				entities: own.entities ?? items.map((r, i) => entityOf(rows, r, i)),
			};
		},
		actions: (ctx) => [...openActions(rows, named(ctx.data)), ...(actions?.(ctx) ?? [])],
	});
};

const openActions = <D, R>(rows: Rows<D, R>, items: R[]): MaybeAction[] =>
	items.map((row, i) => {
		const target = rows.open?.(row);

		const hint = rows.hint?.(row, i);

		return (
			target &&
			action(`open:${rows.id(row)}`, `Open ${rows.label(row, i)}`, target, {
				placement: rows.placement ?? 'beside',
				suggest: i < (rows.suggest ?? 2),
				...(hint ? { hint } : {}),
			})
		);
	});
