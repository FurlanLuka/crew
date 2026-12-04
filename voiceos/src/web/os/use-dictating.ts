// Whether generative-ui's dictation is this pane's message box. While it is, nothing on the card
// opens beside it: the card beside would become the pane in use, which ends the dictation and drops
// its words (the session server's dropStaleDictation).
import { useDictation } from '@furlanluka/gen-ui-react/use-workspace';
import { isDictatingHere } from './composer.js';
import { usePane } from './os-context.js';

export const useIsDictatingHere = (): boolean => {
	const found = useDictation();
	const pane = usePane();

	return Boolean(found && isDictatingHere(found.capture, pane.id));
};
