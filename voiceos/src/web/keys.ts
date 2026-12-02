// The keys Voice OS reads, as the page asks for them: only Soniox's, for dictation.
import type { State } from '../shared/protocol.js';

export type KeyName = 'soniox';

// state.setup.missing names each missing key by its file.
export const isKeyMissing = (state: State, name: KeyName): boolean =>
	state.setup.missing.some((entry) => entry.endsWith(`${name}.key`));

// Dictation is speech-to-text through Soniox: without its key the mic has nothing to send to.
export const canDictate = (state: State): boolean => !isKeyMissing(state, 'soniox');
