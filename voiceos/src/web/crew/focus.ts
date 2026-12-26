// Which workstream the Crew session is on, pure: the last one named in the crew commands it ran or
// in the messages sent to it. Only a ref crew lists counts, and never one inside a path or a branch
// name (~/.crew/workspaces/store/main/…, crew/store/main/api).
import type { StreamItem } from '../../shared/protocol.js';
import { machineOf, toLocalRef } from '../../shared/machine-ref.js';
import { type CrewCall, readCrewCalls } from './recorded.js';

export interface FocusTarget {
	// With its machine: vm1:store/main.
	ref: string;
	// Another machine's name, as people say it; null for this Mac.
	machineName: string | null;
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A ref inside a path, a branch or a file name has a slash, a dot or a word character against one
// of its ends; a sentence's own full stop after it does not count.
const refPattern = (ref: string): RegExp =>
	new RegExp(`(?<![\\w./~-])${escapeRegExp(ref)}(?![\\w/-]|\\.\\w)`, 'g');

// The last of these refs the text names, by where it is named.
const findRefIn = (text: string, refs: string[]): string | null => {
	let found: { ref: string; at: number } | null = null;

	for (const ref of refs) {
		for (const match of text.matchAll(refPattern(ref))) {
			if (!found || match.index > found.at) {
				found = { ref, at: match.index };
			}
		}
	}

	return found?.ref ?? null;
};

// crew add repo store, crew rm binding store API_URL, crew dev add store: what they name is a repo, or
// a whole project.
const REPO_NOUNS = new Set(['repo', 'repos', 'project', 'projects', 'binding', 'bindings']);
const REPO_DEV_VERBS = new Set(['add', 'rm', 'setup']);

const isAboutRepo = ([verb = '', noun = '']: string[]): boolean =>
	REPO_NOUNS.has(noun) || (verb === 'dev' && REPO_DEV_VERBS.has(noun));

// crew takes a bare <project> for a project with one workstream. A repo named after it (crew env store
// api) can share a project's name, so the first word that is one is it.
const bareProjectIn = (args: string[], refs: string[]): string | null => {
	const words = args.filter((word) => !word.startsWith('-'));

	if (isAboutRepo(words)) {
		return null;
	}

	const named = words
		.map((word) => refs.filter((ref) => ref.startsWith(`${word}/`)))
		.find((matches) => matches.length === 1);

	return named?.[0] ?? null;
};

const refOfCall = (call: CrewCall, targets: FocusTarget[]): string | null => {
	const there = targets.filter((target) => machineOf(target.ref) === call.machine);
	const refs = there.map((target) => toLocalRef(target.ref));
	const local = findRefIn(call.args.join(' '), refs) ?? bareProjectIn(call.args, refs);

	return there.find((target) => toLocalRef(target.ref) === local)?.ref ?? null;
};

// Words name a workstream as every machine does; the machine's name in them says whose. Without one
// it is this Mac's, else the only machine that has it.
const refOfWords = (text: string, targets: FocusTarget[]): string | null => {
	const local = findRefIn(text, [...new Set(targets.map((target) => toLocalRef(target.ref)))]);
	const held = targets.filter((target) => toLocalRef(target.ref) === local);
	const words = text.toLowerCase();

	return (
		(
			held.find(
				(target) => target.machineName && words.includes(target.machineName.toLowerCase()),
			) ??
			held.find((target) => target.machineName === null) ??
			held[0]
		)?.ref ?? null
	);
};

const readNamed = (item: StreamItem, targets: FocusTarget[]): string | null => {
	if (item.kind === 'user') {
		return refOfWords(item.text, targets);
	}

	if (item.kind !== 'tool' || item.name !== 'Bash' || !item.summary.startsWith('run ')) {
		return null;
	}

	for (const call of readCrewCalls(item.summary.slice('run '.length)).toReversed()) {
		const ref = refOfCall(call, targets);

		if (ref) {
			return ref;
		}
	}

	return null;
};

export interface FindFocusParams {
	stream: StreamItem[];
	targets: FocusTarget[];
}

export const findFocus = ({ stream, targets }: FindFocusParams): string | null => {
	for (const item of stream.toReversed()) {
		const ref = readNamed(item, targets);

		if (ref) {
			return ref;
		}
	}

	return null;
};
