// The keys crew's server reads, as the page asks for them: Soniox's for dictation, and the two only the
// Voice OS tab needs (never reported missing, so their state comes from crew server keys).
import { countOf } from './count.js';
import { KEY_INFO } from './key-info.js';
import type { State } from '../shared/protocol.js';
import { describeRefusal, isOk, type UseCrew } from './setup/api.js';

export type KeyName = 'soniox' | 'jev' | 'anthropic';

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
	name: KeyName,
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

const OS_KEYS = Object.values(KEY_INFO);

// What the Voice OS tab still needs, on Home: null when nothing, or while crew has not said.
export const describeOsKeys = (
	rows: Pick<UseCrew<KeyStatusRow[]>, 'data' | 'reply' | 'isLoading'>,
): string | null => {
	const missing = OS_KEYS.filter(({ name }) => readOptionalKeyState(rows, name).kind === 'missing');
	const [only] = missing;

	if (!only) {
		return null;
	}

	return missing.length === 1
		? `Needs its ${only.title} key`
		: `Needs ${countOf(missing.length, 'key')}`;
};
