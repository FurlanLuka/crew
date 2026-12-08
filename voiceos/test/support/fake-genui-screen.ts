// The fake session server's screen, pure: the groups of panes, where a result goes (replace, beside
// in a slot, a new group that parks the rest, a group asked for again brought back), what closing
// does, the chips it offers, and the fake Jev that picks an action by the words a request shares with
// its label, and a dictation's rules (what an utterance does to it, when its pane has gone). The I/O
// around it is fake-genui.ts.
import {
	type ActionParam,
	type ActionSpec,
	type Args,
	type Capture,
	dictatedParamOf,
	MAX_DICTATION_CHARS,
	type PaneResult,
	type Suggestion,
	unboundVerbatimOf,
	type ViewPane,
	type WorkspaceView,
} from '@furlanluka/gen-ui-workspace/protocol';

export interface Pane {
	id: string;
	tool: string;
	args: Args;
	resultId: string;
	result: PaneResult;
	stale: boolean;
}

export interface Group {
	id: string;
	panes: Pane[];
}

export interface Pending {
	id: string;
	action: ActionSpec;
	paneId: string | null;
	args: Args;
}

// Speech taken word for word into one field of one pane's action, one piece per utterance.
export interface Dictation {
	paneId: string;
	actionId: string;
	field: string;
	pieces: string[];
}

export interface Screen {
	groups: Group[];
	// The pane in use: the one a dictation belongs to, the last opened or acted on.
	active: string | null;
	pending: Pending | null;
	historyDepth: number;
	roots: ActionSpec[];
	dictation: Dictation | null;
}

let counter = 0;

export const nextId = (prefix: string): string => {
	counter += 1;

	return `${prefix}${counter}`;
};

export const groupKeyOf = (tool: string, args: Args): string => `${tool} ${JSON.stringify(args)}`;

const keyOfGroup = (group: Group | undefined): string | null =>
	group?.panes[0] ? groupKeyOf(group.panes[0].tool, group.panes[0].args) : null;

// A click has no words: an action that still needs the person's own is said, never a chip, but for a
// dictated one on a pane, whose click opens its field.
const isChip = (action: ActionSpec, onPane = false): boolean =>
	action.suggest !== false &&
	(unboundVerbatimOf(action).length === 0 || (onPane && dictatedParamOf(action) !== null));

// The chips, as the real server orders them: the centre's actions, then the roots (not the one in
// play). While a confirmation waits, only its yes and cancel.
export const suggestionsOf = ({ groups, pending, roots }: Screen): Suggestion[] => {
	if (pending) {
		return [
			{
				label: 'Yes',
				key: 'confirm_yes',
				stamp: pending.id,
				from: 'workspace',
				placement: 'confirm',
				destructive: Boolean(pending.action.destructive),
			},
			{
				label: 'No, cancel',
				key: 'confirm_no',
				stamp: pending.id,
				from: 'workspace',
				placement: 'confirm',
				destructive: false,
			},
		];
	}

	const centre = groups[0]?.panes ?? [];
	const centreKey = keyOfGroup(groups[0]);

	return [
		...centre.flatMap((pane) =>
			pane.result.actions
				.filter((action) => isChip(action, true))
				.map(
					(action): Suggestion => ({
						label: action.label,
						key: `${pane.id}.${action.id}`,
						stamp: pane.resultId,
						from: 'pane',
						placement: action.placement,
						destructive: Boolean(action.destructive),
					}),
				),
		),
		...roots
			.filter((root) => isChip(root) && groupKeyOf(root.tool, root.args) !== centreKey)
			.map(
				(root): Suggestion => ({
					label: root.label,
					key: `root.${root.id}`,
					stamp: null,
					from: 'root',
					placement: 'new',
					destructive: false,
				}),
			),
	];
};

export const isInCentre = (groups: Group[], paneId: string): boolean =>
	Boolean(groups[0]?.panes.some((pane) => pane.id === paneId));

// After a close the pane in use is the centre's last, as workspace-rules.ts closePane has it.
export const activeAfterClose = (groups: Group[]): string | null =>
	groups[0]?.panes.at(-1)?.id ?? null;

// The action a dictation fills, as the centre offers it now: null once its pane is gone or parked,
// stops offering it, or another pane is the active one (session.ts dictatedAction and
// dropStaleDictation).
export const dictatedActionOf = (
	{ groups, active }: Pick<Screen, 'groups' | 'active'>,
	dictation: Dictation,
): { pane: Pane; action: ActionSpec } | null => {
	const pane = groups[0]?.panes.find((each) => each.id === dictation.paneId);
	const action = pane?.result.actions.find((each) => each.id === dictation.actionId);

	return pane &&
		action &&
		(active === null || active === pane.id) &&
		dictatedParamOf(action) === dictation.field
		? { pane, action }
		: null;
};

// A hand copy of gen-ui-workspace's decide.ts acceptedArgs: a click's argument counts only for a
// declared param it fits.
const fits = (param: ActionParam, value: Args[string]): boolean => {
	if (value === null) {
		return param.type === 'enum' ? Boolean(param.clearable) : true;
	}

	switch (param.type) {
		case 'enum':
			return typeof value === 'string' && param.options.includes(value);
		case 'number':
			return (
				typeof value === 'number' &&
				(param.min === undefined || value >= param.min) &&
				(param.max === undefined || value <= param.max)
			);
		case 'text':
		case 'entity':
			return typeof value === 'string';
	}
};

export const acceptedArgs = (params: Record<string, ActionParam>, args: Args): Args =>
	Object.fromEntries(
		Object.entries(args).filter(([name, value]) => {
			const param = Object.hasOwn(params, name) ? params[name] : undefined;

			return param !== undefined && fits(param, value);
		}),
	);

// A click brings no words of its own: a verbatim param it leaves unbound is asked for, but for a
// dictated one, whose field opens (session.ts click).
export const isMissingWords = (action: ActionSpec, args: Args): boolean => {
	const bound = { ...action, args: { ...action.args, ...args } };

	return unboundVerbatimOf(bound).length > 0 && !dictatedParamOf(bound);
};

// The words said along with a request that picked a dictated action, which its dictation starts
// with. The real server asks a model for them (observer.ts ownPieces); here they follow a colon or
// "saying": "message store-front: run the tests".
export const dictatedWordsOf = (heard: string): string =>
	/(?::|\bsaying\b)\s*(.+)$/i.exec(heard)?.[1]?.trim() ?? '';

export const textOf = (dictation: Dictation): string => dictation.pieces.join(' ');

const captureOf = (screen: Screen): Capture | null => {
	const { dictation } = screen;
	const found = dictation && dictatedActionOf(screen, dictation);

	return dictation && found
		? {
				paneId: dictation.paneId,
				actionId: dictation.actionId,
				field: dictation.field,
				label: found.action.label,
				text: textOf(dictation),
			}
		: null;
};

export type DictationStep =
	| { kind: 'append' | 'append_send'; piece: string }
	| { kind: 'send' | 'cancel' | 'undo' | 'ignore' };

// The commands, each only as the whole utterance: "send me the logs" is text.
const COMMANDS = {
	send: ['send', 'send it', 'done'],
	cancel: ['cancel', 'cancel it', 'stop dictating'],
	undo: ['undo', 'undo that', 'scratch that'],
} as const;

const bare = (text: string): string =>
	text
		.toLowerCase()
		.replace(/^[\s"'“”‘’.,!?;:…-]+|[\s"'“”‘’.,!?;:…-]+$/g, '')
		.replace(/^(?:please\s+)|(?:\s+please)$/g, '');

export const dictationStep = (dictation: Dictation, heard: string): DictationStep => {
	const piece = heard.trim();
	const said = bare(piece);

	if (!said) {
		return { kind: 'ignore' };
	}

	for (const kind of ['send', 'cancel', 'undo'] as const) {
		if ((COMMANDS[kind] as readonly string[]).includes(said)) {
			return { kind };
		}
	}

	// "…, send": the words before it go in, then it sends.
	const before = beforeTrailingSend(piece);
	const kept = before ?? piece;
	// A piece that does not fit whole is left out whole.
	const room = MAX_DICTATION_CHARS - textOf(dictation).length - (dictation.pieces.length ? 1 : 0);

	if (kept.length > room) {
		return before === null ? { kind: 'ignore' } : { kind: 'send' };
	}

	return before === null ? { kind: 'append', piece } : { kind: 'append_send', piece: kept };
};

// "Send" closing an utterance, set apart by a comma or a full stop: the words before it, a full stop
// kept, a comma not. "Tell me which logs to send" is text (null).
export const beforeTrailingSend = (piece: string): string | null => {
	const found = /^(.*\S)\s*([,.])\s*send(?:\s+it)?[\s.!]*$/i.exec(piece);

	if (!found?.[1]) {
		return null;
	}

	return found[2] === '.' ? `${found[1]}.` : found[1];
};

// The action the active pane dictates into when nothing else is meant: its first dictated one
// (0.3.1 dictation by default). None while a confirmation waits.
export const defaultDictationOf = ({
	groups,
	active,
	pending,
}: Pick<Screen, 'groups' | 'active' | 'pending'>): {
	pane: Pane;
	action: ActionSpec;
	field: string;
} | null => {
	const pane = pending ? undefined : groups[0]?.panes.find((each) => each.id === active);

	for (const action of pane?.result.actions ?? []) {
		const field = dictatedParamOf(action);

		if (pane && field) {
			return { pane, action, field };
		}
	}

	return null;
};

// The box edited by hand: one piece from then on.
export const piecesOf = (text: string): string[] => {
	const whole = text.trim().slice(0, MAX_DICTATION_CHARS);

	return whole ? [whole] : [];
};

export const toView = (screen: Screen): WorkspaceView => ({
	groups: screen.groups.map((group) => ({
		id: group.id,
		title: group.panes[0]?.result.title ?? '',
		panes: group.panes.map((pane): ViewPane => {
			const isPending = screen.pending?.paneId === pane.id;

			return {
				id: pane.id,
				tool: pane.tool,
				args: pane.args,
				resultId: pane.resultId,
				title: pane.result.title,
				subtitle: pane.result.subtitle,
				summary: pane.result.summary,
				size: pane.result.size,
				stale: pane.stale,
				confirm: isPending ? (screen.pending?.action.confirm ?? null) : null,
				confirmDestructive: isPending && Boolean(screen.pending?.action.destructive),
			};
		}),
	})),
	active: screen.active,
	pendingLabel: screen.pending?.action.confirm ?? null,
	pendingId: screen.pending?.id ?? null,
	canUndo: screen.historyDepth > 0,
	historyDepth: screen.historyDepth,
	suggestions: suggestionsOf(screen),
	capture: captureOf(screen),
});

// Where a result goes; from: the pane its action was on (null: a root, news).
export const place = (
	groups: Group[],
	pane: Pane,
	placement: string,
	from: string | null,
	slotOf: (tool: string) => string,
): Group[] => {
	const group = groups.find((each) => each.panes.some((one) => one.id === from));

	if (placement === 'new' || !group) {
		const key = groupKeyOf(pane.tool, pane.args);
		const existing = groups.find((each) => keyOfGroup(each) === key);
		const others = groups.filter((each) => each !== existing);

		return [
			existing
				? { ...existing, panes: [pane, ...existing.panes.slice(1)] }
				: { id: nextId('g'), panes: [pane] },
			...others,
		];
	}

	if (placement === 'beside') {
		const slot = slotOf(pane.tool);
		const kept = group.panes.filter((each, index) => index === 0 || slotOf(each.tool) !== slot);

		return groups.map((each) =>
			each === group ? { ...group, panes: [...kept, pane].slice(0, 3) } : each,
		);
	}

	return groups.map((each) =>
		each === group
			? { ...group, panes: group.panes.map((one) => (one.id === from ? pane : one)) }
			: each,
	);
};

// A main pane closes its group; a side pane only itself.
export const close = (groups: Group[], paneId: string): Group[] =>
	groups
		.map((group) =>
			group.panes[0]?.id === paneId
				? { ...group, panes: [] }
				: { ...group, panes: group.panes.filter((pane) => pane.id !== paneId) },
		)
		.filter((group) => group.panes.length > 0);

const toWords = (text: string): Set<string> =>
	new Set(
		text
			.toLowerCase()
			.replace(/[^a-z0-9 ]+/g, ' ')
			.split(' ')
			.filter((word) => word.length > 2 && !['the', 'and', 'for', 'show', 'open'].includes(word)),
	);

// A command clearly meant, as the real server's confidence threshold has it: here, two or more words
// shared with its label, and no other label sharing as many.
export const pickClearly = <T extends { action: ActionSpec }>(
	text: string,
	candidates: T[],
): T | null => {
	const asked = toWords(text);
	const scored = candidates
		.map((candidate) => ({
			candidate,
			score: [...toWords(candidate.action.label)].filter((word) => asked.has(word)).length,
		}))
		.sort((a, b) => b.score - a.score);
	const [best, next] = scored;

	return best && best.score >= 2 && (!next || next.score < best.score) ? best.candidate : null;
};

// Words that say an action's label and nothing more: "input", "Input.".
export const isLabelAlone = (text: string, action: ActionSpec): boolean => {
	const said = text
		.toLowerCase()
		.replace(/[^a-z0-9 ]+/g, ' ')
		.trim();

	return (
		said !== '' &&
		said ===
			action.label
				.toLowerCase()
				.replace(/[^a-z0-9 ]+/g, ' ')
				.trim()
	);
};

// The fake Jev: the action whose label shares the most words with the request.
export const pickByWords = <T extends { action: ActionSpec }>(
	text: string,
	candidates: T[],
): T | null => {
	const asked = toWords(text);
	let best: { candidate: T; score: number } | null = null;

	for (const candidate of candidates) {
		const score = [...toWords(candidate.action.label)].filter((word) => asked.has(word)).length;

		if (score > 0 && (!best || score > best.score)) {
			best = { candidate, score };
		}
	}

	return best?.candidate ?? null;
};
