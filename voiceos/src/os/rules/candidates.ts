import {
	type ActionSpec,
	CLOSE_TOOL,
	dictatedParamOf,
	type Entity,
	type Suggestion,
	type TurnSource,
	unboundVerbatimOf,
} from '../../shared/os-protocol.js';
import type { WorkspaceState } from './state.js';
import { backOf, centreOf, groupKeyOf } from './workspace-rules.js';

export type MetaKind = 'answer_from_screen' | 'chit_chat' | 'unsupported';
export type BuiltinKind = 'close' | 'close_all' | 'back' | 'undo' | 'debug_note';

/**
 * `group`: candidates that do the same thing. A near-tie inside one group is merged, never asked about.
 * An action's group defaults to its tool.
 */
export type Candidate = (
	| {
			kind: 'action';
			key: string;
			label: string;
			action: ActionSpec;
			paneId: string | null;
			resultId: string | null;
	  }
	| { kind: 'focus'; key: string; label: string; groupId: string }
	| { kind: 'builtin'; key: string; label: string; builtin: BuiltinKind; paneId: string | null }
	| { kind: 'confirm'; key: string; label: string; answer: 'yes' | 'no'; pendingId: string }
	/** The answer to "Did you mean: X?": the workspace offered one thing, and waits for a yes or a no */
	| { kind: 'offer'; key: string; label: string; answer: 'yes' | 'no' }
	| { kind: 'meta'; key: string; label: string; meta: MetaKind }
) & {
	group?: string;
	/** The `group` of the candidate that would open the same card: "open it" and "go back to it" are one request */
	reaches?: string;
};

const META: Record<MetaKind, string> = {
	answer_from_screen:
		'A question that can be answered from what is already on screen, including the choices a form field offers; nothing needs to change',
	chit_chat: 'Thanks, greetings, goodbye or small talk; no request about data or the screen',
	unsupported: 'A request about data or the screen that none of the other options can do',
};

/**
 * The same option while the voice knows what lately went on in a pane: Jev never sees those lines, so it is
 * told what they can answer, and what only the pane itself can.
 */
const ANSWER_OBSERVED =
	'A question about where things stand on screen: what an open pane or session is doing, its status, what it said, found or was asked last. Never a question of why or how something was done or should be, and nothing to do';

/** What Jev reads for an action: its label, with the hint that tells look-alikes apart. */
const jevLabelOf = (action: ActionSpec): string =>
	action.hint ? `${action.label} (${action.hint})` : action.label;

const focusGroupOf = (groupId: string): string => `focus:${groupId}`;

/**
 * The group in orbit an action would only bring back, as `place` decides: beside another card, or in place of a
 * side pane, it opens a card of its own.
 */
const reachesOf = (
	state: WorkspaceState,
	action: ActionSpec,
	paneId: string | null,
): { reaches?: string } => {
	const isInItsPlace =
		action.placement === 'beside' ||
		(action.placement === 'replace' && paneId !== null && paneId !== centreOf(state)[0]?.id);

	if (isInItsPlace || Object.keys(action.params).length > 0) {
		return {};
	}

	const key = groupKeyOf(action.tool, action.args);
	const group = state.groups.slice(1).find((g) => g.key === key);

	return group ? { reaches: focusGroupOf(group.id) } : {};
};

interface CandidatesParams {
	state: WorkspaceState;
	roots: ActionSpec[];
	canUndo: boolean;
	source: TurnSource;
	/** What the workspace just offered ("Did you mean: Close this pane?"), by its spoken label */
	offer?: string | undefined;
}

/** Everything the latest request can mean: root tools, the centre panes' actions, built-ins, orbit groups and meta. */
export const candidatesOf = ({
	state,
	roots,
	canUndo,
	source,
	offer,
}: CandidatesParams): Candidate[] => {
	const out: Candidate[] = [];

	if (offer) {
		// A model's own words never count as the person's yes
		if (source !== 'model_request') {
			out.push({
				kind: 'offer',
				key: 'offer_yes',
				label: `Yes, that is what I meant: the person agrees (${offer})`,
				answer: 'yes',
			});
		}

		out.push({
			kind: 'offer',
			key: 'offer_no',
			label: `No, not that: the person declines (${offer}) without asking for anything else`,
			answer: 'no',
		});
	}

	if (state.pending) {
		const what = state.pending.action.confirm ?? state.pending.action.label;

		// A model's own words never count as the person's yes
		if (source !== 'model_request') {
			out.push({
				kind: 'confirm',
				key: 'confirm_yes',
				label: `Yes, go ahead: the person confirms (${what})`,
				answer: 'yes',
				pendingId: state.pending.id,
			});
		}

		out.push({
			kind: 'confirm',
			key: 'confirm_no',
			label: `No, cancel: the person declines (${what})`,
			answer: 'no',
			pendingId: state.pending.id,
		});
	}

	for (const action of roots) {
		out.push({
			kind: 'action',
			key: `root.${action.id}`,
			label: jevLabelOf(action),
			action,
			paneId: null,
			resultId: null,
			...reachesOf(state, action, null),
		});
	}

	for (const pane of centreOf(state)) {
		for (const action of pane.result.actions) {
			out.push({
				kind: 'action',
				key: `${pane.id}.${action.id}`,
				label: `[${pane.result.title}] ${jevLabelOf(action)}`,
				action,
				paneId: pane.id,
				resultId: pane.resultId,
				...reachesOf(state, action, pane.id),
				// A pane's own close does what "close this pane" does: a near-tie between them is never asked about
				...(action.tool === CLOSE_TOOL ? { group: `close:${pane.id}` } : {}),
			});
		}
	}

	const active = centreOf(state).find((p) => p.id === state.active);

	if (active) {
		out.push({
			kind: 'builtin',
			key: 'builtin.close',
			label: `Close only this pane: ${active.result.title}`,
			builtin: 'close',
			paneId: active.id,
			group: `close:${active.id}`,
		});
	}

	if (state.groups.length > 0) {
		out.push({
			kind: 'builtin',
			key: 'builtin.close_all',
			label: 'Close everything: clear the whole workspace, every pane and group',
			builtin: 'close_all',
			paneId: null,
		});
	}

	const back = backOf(state);

	// With somewhere to go it merges with the focus or close it would do; without, it still answers "go back"
	// plainly instead of a "did you mean" between unrelated options
	if (back) {
		const target =
			back.kind === 'focus' ? state.groups.find((g) => g.id === back.groupId)?.panes[0] : undefined;
		out.push({
			kind: 'builtin',
			key: 'builtin.back',
			label: target
				? `Go back, to where I was before (${target.result.spokenTitle})`
				: 'Go back, to where I was before',
			builtin: 'back',
			paneId: null,
			group: back.kind === 'focus' ? focusGroupOf(back.groupId) : `close:${back.paneId}`,
		});
	}

	if (!back && state.groups.length > 0) {
		out.push({
			kind: 'builtin',
			key: 'builtin.back',
			label: 'Go back (there is nothing behind this view)',
			builtin: 'back',
			paneId: null,
		});
	}

	if (canUndo) {
		out.push({
			kind: 'builtin',
			key: 'builtin.undo',
			label: 'Undo the last change',
			builtin: 'undo',
			paneId: null,
		});
	}

	out.push({
		kind: 'builtin',
		key: 'builtin.debug_note',
		label: 'Add a debug note: the person wants to record a note about a problem for debugging',
		builtin: 'debug_note',
		paneId: null,
	});

	for (const group of state.groups.slice(1)) {
		const main = group.panes[0];

		if (main) {
			out.push({
				kind: 'focus',
				key: `focus.${group.id}`,
				label: `Go back to ${main.result.spokenTitle} (in orbit)`,
				groupId: group.id,
				group: focusGroupOf(group.id),
			});
		}
	}

	for (const [meta, label] of Object.entries(META) as [MetaKind, string][]) {
		const isObserved =
			meta === 'answer_from_screen' && centreOf(state).some((pane) => pane.result.observed?.length);

		out.push({ kind: 'meta', key: meta, label: isObserved ? ANSWER_OBSERVED : label, meta });
	}

	return out;
};

interface SuggestionsParams {
	state: WorkspaceState;
	roots: ActionSpec[];
	canUndo: boolean;
}

/**
 * A chip reads as something to say. Hints now travel in `hint`; this still strips a trailing "(row 3)" from
 * labels written before it existed.
 */
export const sayable = (label: string): string => label.replace(/\s*\([^)]*\)$/, '');

/**
 * A chip is clicked, and a click has no words: an action that still needs the person's own words is said,
 * never offered as a chip (its label would be sent as the message). A dictated one on a pane is: the click
 * opens its field, and the words come after.
 */
const isChip = (action: ActionSpec, onPane = false): boolean =>
	action.suggest !== false &&
	(unboundVerbatimOf(action).length === 0 || (onPane && dictatedParamOf(action) !== null));

/**
 * Chips to say: the active pane first, then the rest of the centre, the workspace built-ins, then root tools.
 * While a confirmation waits, only its yes and cancel. Each carries the candidate key it runs as when clicked,
 * and the result, pane or confirmation it was made for (`stamp`), so a click on an outdated chip is refused.
 */
export const suggestionsOf = ({ state, roots, canUndo }: SuggestionsParams): Suggestion[] => {
	const centre = centreOf(state);
	const active = centre.find((p) => p.id === state.active) ?? centre[0];
	const ordered = active ? [active, ...centre.filter((p) => p !== active)] : [];
	const out: Suggestion[] = [];

	if (state.pending) {
		return [
			{
				label: 'Yes',
				key: 'confirm_yes',
				stamp: state.pending.id,
				from: 'workspace',
				placement: 'confirm',
				destructive: Boolean(state.pending.action.destructive),
			},
			{
				label: 'No, cancel',
				key: 'confirm_no',
				stamp: state.pending.id,
				from: 'workspace',
				placement: 'confirm',
				destructive: false,
			},
		];
	}

	for (const pane of ordered) {
		for (const action of pane.result.actions) {
			if (isChip(action, true)) {
				out.push({
					label: sayable(action.label),
					key: `${pane.id}.${action.id}`,
					stamp: pane.resultId,
					from: 'pane',
					placement: action.placement,
					destructive: Boolean(action.destructive),
				});
			}
		}
	}

	if (active) {
		out.push({
			label: `Close ${active.result.spokenTitle}`,
			key: 'builtin.close',
			stamp: active.id,
			from: 'workspace',
			placement: 'built in',
			destructive: false,
		});
	}

	const previousGroup = state.groups[1];
	const previous = previousGroup?.panes[0];

	if (previousGroup && previous) {
		out.push({
			label: `Go back to ${previous.result.spokenTitle}`,
			key: `focus.${previousGroup.id}`,
			stamp: null,
			from: 'workspace',
			placement: 'built in',
			destructive: false,
		});
	}

	// A chip only with more than one group: with one, "close this" already says it
	if (state.groups.length > 1) {
		out.push({
			label: 'Close everything',
			key: 'builtin.close_all',
			stamp: null,
			from: 'workspace',
			placement: 'built in',
			destructive: false,
		});
	}

	if (canUndo) {
		out.push({
			label: 'Undo that',
			key: 'builtin.undo',
			stamp: null,
			from: 'workspace',
			placement: 'built in',
			destructive: false,
		});
	}

	const centreKey = state.groups[0]?.key;

	for (const root of roots) {
		if (isChip(root) && groupKeyOf(root.tool, root.args) !== centreKey) {
			out.push({
				label: sayable(root.label),
				key: `root.${root.id}`,
				stamp: null,
				from: 'root',
				placement: 'new',
				destructive: false,
			});
		}
	}

	// Two people with the same name would read as the same chip: say it once, Jev asks which one
	return out.filter(
		(s, i) =>
			out.findIndex(
				(o) => o.label === s.label && o.from === s.from && o.destructive === s.destructive,
			) === i,
	);
};

/** `id`, `userId`, `invoice_id`: a record reference, never said aloud as its raw value */
const RECORD_REF = /(^id$|Id$|_id$)/;

/**
 * Fills `{param}` in a confirmation with what is on screen: "Disable {id}?" → "Disable Diego Ruiz?". An entity
 * is named by its spoken label; a plain value (a role, a page) is said as it is; a record reference with no
 * entity on screen, or anything else, is "this one".
 */
export const confirmTextOf = (
	text: string,
	args: Record<string, unknown>,
	entities: Entity[],
): string =>
	text.replace(/\{(\w+)\}/g, (_match, name: string) => {
		const value = args[name];
		const entity = entities.find((e) => e.id === value);

		if (entity) {
			return entity.spoken ?? sayable(entity.label);
		}

		const plain =
			(typeof value === 'string' || typeof value === 'number') && !RECORD_REF.test(name);

		return plain ? String(value) : 'this one';
	});
