// A root action run the way the session server takes it: as the chip it offers. A root it is not
// offering (a confirmation waits, or that list is already in play) cannot be run, and its button
// says so by being off.
import { useSessionClient, useWorkspace } from '@furlanluka/gen-ui-react/use-workspace';
import type { Suggestion } from '@furlanluka/gen-ui-workspace/protocol';
import { useCallback } from 'react';

export const findRootChip = (
	suggestions: Suggestion[] | undefined,
	id: string,
): Suggestion | null => suggestions?.find((chip) => chip.key === `root.${id}`) ?? null;

export const useRootChip = () => {
	const { view } = useWorkspace();
	const genui = useSessionClient();
	const chipOf = useCallback((id: string) => findRootChip(view?.suggestions, id), [view]);
	const run = useCallback(
		(id: string): boolean => {
			const chip = chipOf(id);

			return chip ? genui.runSuggestion(chip) : false;
		},
		[chipOf, genui],
	);

	return { has: (id: string) => chipOf(id) !== null, run };
};
