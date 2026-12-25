// The keys crew's server reads, as the page asks for them: Soniox's for dictation, and the two only
// talking to the Voice OS tab takes (never reported missing, so their state comes from crew server keys).
import type { State } from '../shared/protocol.js';
import type { VoiceKeyName } from '../shared/voice-keys.js';
import { describeRefusal, isOk, type UseCrew } from './setup/api.js';

// crew server keys --json, one row per key.
export interface KeyStatusRow {
	name: string;
	set: boolean;
	optional?: boolean;
}

// unknown: crew answered without a row for the key (one that does not list it), so neither "set"
// nor "not set" would be true.
export type KeyState =
	| { kind: 'loading' }
	| { kind: 'error'; line: string }
	| { kind: 'set' }
	| { kind: 'missing' }
	| { kind: 'unknown' };

// Before crew answers nothing is known: a key is never "not set" only because the read is on its way.
export const readOptionalKeyState = (
	{ data, reply, isLoading }: Pick<UseCrew<KeyStatusRow[]>, 'data' | 'reply' | 'isLoading'>,
	name: VoiceKeyName,
): KeyState => {
	if (Array.isArray(data)) {
		const row = data.find((entry) => entry.name === name);

		return row ? { kind: row.set ? 'set' : 'missing' } : { kind: 'unknown' };
	}

	if (isLoading || !reply) {
		return { kind: 'loading' };
	}

	return {
		kind: 'error',
		line: isOk(reply) ? 'crew answered something this page cannot read' : describeRefusal(reply),
	};
};

// state.setup.missing names each missing key by its file.
export const isKeyMissing = (state: State, name: 'soniox'): boolean =>
	state.setup.missing.some((entry) => entry.endsWith(`${name}.key`));

// Dictation is speech-to-text through Soniox: without its key the mic has nothing to send to.
export const canDictate = (state: State): boolean => !isKeyMissing(state, 'soniox');
