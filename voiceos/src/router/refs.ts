import type { Session, State } from '../shared/protocol.js';
import { NUMBER_WORDS } from '../shared/spoken.js';
import { isSetupRef, splitRef } from '../shared/machine-ref.js';
import { readMachineName } from '../shared/machines.js';

const DIGIT_WORDS: Record<string, string> = Object.fromEntries(
	NUMBER_WORDS.map((word, digit) => [word, String(digit)]),
);

export const normalizeName = (text: string): string => {
	const words = text
		.toLowerCase()
		.split(/[\s\-_/]+/)
		.map((word) => DIGIT_WORDS[word] ?? word);

	return words
		.join('')
		.replace(/[^a-z0-9]/g, '')
		.replace(/^work(?=\d)/, 'wrk')
		.replace(/(?<=[a-z])work(?=\d)/, 'wrk');
};

// name: the developer's own for it; the crew words keep working beside it.
const listAliases = (session: Session, machineName: string | null, name?: string): string[] => {
	const { local, workspace, worktree } = splitRef(session.ref);
	const names = [
		name ?? '',
		local,
		session.label,
		worktree,
		`${workspace} ${worktree}`,
		`${worktree} in ${workspace}`,
	].filter(Boolean);
	// Another machine's session also answers to its name in front: "build box store-front wrk1".
	const aliases = new Set(
		machineName ? [...names, ...names.map((name) => `${machineName} ${name}`)] : names,
	);

	return [...aliases].map(normalizeName);
};

// Every session among refs answering to the name. Exact alias matches only: anything fuzzier ("the
// checkout work") matches nothing. "the crew main session" names crew/main as much as "crew main".
// A setup session never answers: it lives in Set up's chat, out of voice's reach.
export const findRefsByName = (state: State, phrase: string, refs: string[]): string[] => {
	const wantedName = normalizeName(
		phrase.replace(/^the\s+/, '').replace(/\s+(?:session|worktree|workspace)$/, ''),
	);

	if (!wantedName) {
		return [];
	}

	return refs.filter((ref) => {
		const session = state.sessions[ref];

		return session && !isSetupRef(ref)
			? listAliases(session, readMachineName(state, ref), state.names[ref]).includes(wantedName)
			: false;
	});
};
