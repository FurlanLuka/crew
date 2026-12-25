// A root action run the way crew's server takes it: as the chip it offers. A root it is not
// offering (a confirmation waits, or that list is already in play) cannot be run, and its button
// says so by being off.
import { useSessionClient, useWorkspace } from './workspace/use-workspace.js';
import type { Suggestion } from '../../shared/os-protocol.js';
import { useCallback } from 'react';

export const findRootChip = (
	suggestions: Suggestion[] | undefined,
	id: string,
): Suggestion | null => suggestions?.find((chip) => chip.key === `root.${id}`) ?? null;

export const useRootChip = () => {
	const { view } = useWorkspace();
	const workspace = useSessionClient();
	const chipOf = useCallback((id: string) => findRootChip(view?.suggestions, id), [view]);
	const run = useCallback(
		(id: string): boolean => {
			const chip = chipOf(id);

			return chip ? workspace.runSuggestion(chip) : false;
		},
		[chipOf, workspace],
	);

	return { has: (id: string) => chipOf(id) !== null, run };
};
