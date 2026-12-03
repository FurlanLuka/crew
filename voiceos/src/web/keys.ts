// The keys Voice OS reads, as the page asks for them: Soniox's for dictation, and the Voice OS tab's
// two optional generative-ui keys (never reported missing, so their state comes from crew server keys).
import type { State } from '../shared/protocol.js';

export type KeyName = 'soniox' | 'genui' | 'genui-announce';

// crew server keys --json, one row per key.
export interface KeyStatusRow {
	name: string;
	set: boolean;
	optional?: boolean;
}

// An optional key is missing when crew's list says it is not set; one crew did not list is too.
export const isOptionalKeyMissing = (rows: KeyStatusRow[] | null, name: KeyName): boolean =>
	!rows?.some((row) => row.name === name && row.set);

// state.setup.missing names each missing key by its file.
export const isKeyMissing = (state: State, name: 'soniox'): boolean =>
	state.setup.missing.some((entry) => entry.endsWith(`${name}.key`));

// Dictation is speech-to-text through Soniox: without its key the mic has nothing to send to.
export const canDictate = (state: State): boolean => !isKeyMissing(state, 'soniox');
