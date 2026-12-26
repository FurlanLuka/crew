// The chat API's group changes: the reducer ignores what it cannot do, so each request is checked
// here first and a refusal says why. Pure.
import { isActive } from '../shared/active.js';
import { findGroup, findGroupOf, toGroupName } from '../shared/groups.js';
import type { SessionGroup, State } from '../shared/protocol.js';
import { accept, refuse, type ActPlan } from './act.js';

const refuseGroup = (id: string): ActPlan => refuse('GROUP_NOT_FOUND', `There is no group ${id}.`);

const refuseInactive = (ref: string): ActPlan =>
	refuse('NOT_ACTIVE', `${ref} is not active: only active sessions are grouped.`);

const refuseName = (): ActPlan => refuse('INVALID_BODY', 'A group needs a name.');

interface GroupCreateRequest {
	name: string;
	refs: [string, string];
}

export const planGroupCreate = (state: State, request: GroupCreateRequest): ActPlan => {
	const name = toGroupName(request.name);
	const [first, second] = request.refs;

	if (!name) {
		return refuseName();
	}

	if (first === second) {
		return refuse('INVALID_BODY', 'A group needs two different sessions.');
	}

	const inactive = request.refs.find((ref) => !isActive(state, ref));

	if (inactive !== undefined) {
		return refuseInactive(inactive);
	}

	const isGrouped = (ref: string): boolean => findGroupOf(state.groups, ref) !== null;
	// The reducer builds a group on a session that is in none: that one leads, or leaves its own first.
	const refs: [string, string] =
		isGrouped(first) && !isGrouped(second) ? [second, first] : [first, second];

	return accept(...(isGrouped(refs[0]) ? [{ type: 'leave_group' as const, ref: refs[0] }] : []), {
		type: 'create_group',
		refs,
		name,
	});
};

export const planGroupRename = (state: State, id: string, name: string): ActPlan => {
	if (!findGroup(state.groups, id)) {
		return refuseGroup(id);
	}

	return toGroupName(name) ? accept({ type: 'rename_group', id, name }) : refuseName();
};

export const planUngroup = (state: State, id: string): ActPlan =>
	findGroup(state.groups, id) ? accept({ type: 'ungroup', id }) : refuseGroup(id);

export const planGroupJoin = (state: State, id: string, ref: string): ActPlan => {
	if (!findGroup(state.groups, id)) {
		return refuseGroup(id);
	}

	return isActive(state, ref) ? accept({ type: 'join_group', id, ref }) : refuseInactive(ref);
};

export const planGroupLeave = (state: State, id: string, ref: string): ActPlan => {
	const group: SessionGroup | null = findGroup(state.groups, id);

	if (!group) {
		return refuseGroup(id);
	}

	// Moved to another group since: leaving would take it out of that one.
	return group.refs.includes(ref)
		? accept({ type: 'leave_group', ref })
		: refuse('SESSION_NOT_FOUND', `${ref} is not in ${group.name}.`);
};
