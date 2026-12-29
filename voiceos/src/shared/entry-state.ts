// How a changelog entry stands, in the words sessions, the write-up and voice are told. One the developer
// closed though it was not finished is done like any other, but never passes for finished work.
export type EntryState = 'open' | 'left' | 'done';

// crew's word for it (internal/changelog: Unfinished).
export const UNFINISHED = 'Unfinished';

export const ENTRY_STATE_WORDS: Record<EntryState, string> = {
	open: 'in progress',
	left: 'left unfinished',
	done: 'done',
};

export const describeEntryState = (state: EntryState, outcome = ''): string =>
	state === 'done' && outcome === UNFINISHED ? 'closed unfinished' : ENTRY_STATE_WORDS[state];
