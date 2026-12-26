// Groups: the page's own arrangement of the active set. Nothing starts or stops;
// groups.json follows (memory/groups.ts).
import { isActive } from '../shared/active.js';
import {
	findGroup,
	findGroupOf,
	nextGroupId,
	normalizeGroups,
	toGroupName,
} from '../shared/groups.js';
import type { Input, SessionGroup, State } from '../shared/protocol.js';
import type { ReducerResult } from './reducer.js';
import { withoutEffects } from './helpers.js';

const GROUP_INPUTS = [
	'create_group',
	'join_group',
	'leave_group',
	'rename_group',
	'ungroup',
	'groups_loaded',
] as const;

type GroupInput = Extract<Input, { type: (typeof GROUP_INPUTS)[number] }>;

const GROUP_INPUT_SET = new Set<string>(GROUP_INPUTS);

export const isGroupInput = (input: Input): input is GroupInput => GROUP_INPUT_SET.has(input.type);

const withoutMember = (groups: SessionGroup[], ref: string): SessionGroup[] =>
	groups.map((group) =>
		group.refs.includes(ref)
			? { ...group, refs: group.refs.filter((kept) => kept !== ref) }
			: group,
	);

const replaceGroup = (groups: SessionGroup[], next: SessionGroup): SessionGroup[] =>
	groups.map((group) => (group.id === next.id ? next : group));

// Saved groups merged with those made since boot: those win, a saved ref they already hold is
// dropped, a saved id they use is renumbered. The reconcile drops refs no longer active.
const mergeLoaded = (state: State, loaded: SessionGroup[]): SessionGroup[] => {
	const groups = [...state.groups];

	for (const saved of loaded) {
		const refs = saved.refs.filter((ref) => !findGroupOf(groups, ref));
		const id = findGroup(groups, saved.id) ? nextGroupId([...groups, ...loaded]) : saved.id;

		groups.push({ ...saved, id, refs });
	}

	return groups;
};

const createGroup = (state: State, input: Extract<GroupInput, { type: 'create_group' }>): State => {
	const [target, added] = input.refs;
	const name = toGroupName(input.name);

	if (
		target === added ||
		!isActive(state, target) ||
		!isActive(state, added) ||
		findGroupOf(state.groups, target) ||
		!name
	) {
		return state;
	}

	const groups = withoutMember(state.groups, added);

	return {
		...state,
		groups: [...groups, { id: nextGroupId(groups), name, refs: [target, added] }],
	};
};

const joinGroup = (state: State, id: string, ref: string): State => {
	const group = findGroup(state.groups, id);

	if (!group || group.refs.includes(ref) || !isActive(state, ref)) {
		return state;
	}

	const joined = { ...group, refs: [...group.refs, ref] };

	return { ...state, groups: replaceGroup(withoutMember(state.groups, ref), joined) };
};

const renameGroup = (state: State, id: string, raw: string): State => {
	const group = findGroup(state.groups, id);
	const name = toGroupName(raw);

	// An empty name keeps the old one: a group is always called something.
	return group && name
		? { ...state, groups: replaceGroup(state.groups, { ...group, name }) }
		: state;
};

export const reduceGroup = (state: State, input: GroupInput): ReducerResult => {
	switch (input.type) {
		case 'create_group':
			return withoutEffects(createGroup(state, input));

		case 'join_group':
			return withoutEffects(joinGroup(state, input.id, input.ref));

		case 'leave_group':
			return withoutEffects({ ...state, groups: withoutMember(state.groups, input.ref) });

		case 'rename_group':
			return withoutEffects(renameGroup(state, input.id, input.name));

		case 'ungroup':
			return withoutEffects({
				...state,
				groups: state.groups.filter((group) => group.id !== input.id),
			});

		case 'groups_loaded':
			return withoutEffects({ ...state, groups: mergeLoaded(state, input.groups) });
	}
};

// Runs after every input: groups follow the active set (a deactivated session leaves its group, one
// left alone dissolves).
export const reconcileGroups = (before: State, after: State): State => {
	if (after.active === before.active && after.groups === before.groups) {
		return after;
	}

	const groups = normalizeGroups(after.groups, after.active);

	return groups === after.groups ? after : { ...after, groups };
};
