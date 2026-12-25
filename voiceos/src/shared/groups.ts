// Session groups: pure rules shared by the reducer and the chat API. A group is a membership over the
// active set.
import { isSetupRef } from './machine-ref.js';
import type { SessionGroup } from './protocol.js';

export const MAX_GROUP_NAME_LENGTH = 40;

// What nextGroupId makes: the gateway and the saved file accept nothing else.
export const GROUP_ID_PATTERN = /^g\d{1,6}$/;

export const findGroupOf = (groups: SessionGroup[], ref: string): SessionGroup | null =>
	groups.find((group) => group.refs.includes(ref)) ?? null;

export const findGroup = (groups: SessionGroup[], id: string): SessionGroup | null =>
	groups.find((group) => group.id === id) ?? null;

// normalizeGroups keeps an unchanged group's object, so identity says whether anything changed.
const isSameGroups = (left: SessionGroup[], right: SessionGroup[]): boolean =>
	left.length === right.length && left.every((group, index) => group === right[index]);

const isSameList = (left: string[], right: string[]): boolean =>
	left.length === right.length && left.every((ref, index) => ref === right[index]);

// Groups as the active set allows them: members still active, each in one group (the first that
// holds it), in the active order; a group left with one member is gone. An active member whose
// machine is out of reach stays. The same array back when nothing changed.
export const normalizeGroups = (groups: SessionGroup[], active: string[]): SessionGroup[] => {
	const held = new Set<string>();
	const normalized: SessionGroup[] = [];

	for (const group of groups) {
		const refs = active.filter(
			(ref) => !isSetupRef(ref) && group.refs.includes(ref) && !held.has(ref),
		);

		if (refs.length < 2) {
			continue;
		}

		for (const ref of refs) {
			held.add(ref);
		}

		normalized.push(isSameList(refs, group.refs) ? group : { ...group, refs });
	}

	return isSameGroups(normalized, groups) ? groups : normalized;
};

// The lowest g<n> no group holds: the store's seq starts again at every boot, so it cannot name one.
export const nextGroupId = (groups: SessionGroup[]): string => {
	const ids = new Set(groups.map((group) => group.id));
	let n = 1;

	while (ids.has(`g${n}`)) {
		n += 1;
	}

	return `g${n}`;
};

// A group's name as kept: spacing folded, cut to the limit; '' is no name.
export const toGroupName = (raw: string): string =>
	raw.trim().replace(/\s+/g, ' ').slice(0, MAX_GROUP_NAME_LENGTH).trim();
