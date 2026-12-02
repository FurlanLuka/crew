// What a line Voice OS would say about its own action ("Sent to checkout. Switch there?") is about,
// so a small model can word it. The fixed text it replaces is always there to fall back on.
export type FollowUpFacts =
	// The developer's words went to that session.
	| { kind: 'sent'; label: string; offersSwitch: boolean }
	// The words wait for the session's current work. Its name is put in front when needed, so the
	// worded line must not say it: label is what it must leave out.
	| { kind: 'queued'; label: string; offersSwitch: boolean }
	| { kind: 'switching'; label: string }
	// skipped: sessions passed over on the way back because they stopped.
	| { kind: 'back'; label: string; skipped: string[] }
	// hasWaitingWords: the developer's words go to it once it is up. Always asks to switch there.
	| { kind: 'activated'; label: string; hasWaitingWords: boolean };

export const offersSwitch = (facts: FollowUpFacts): boolean => {
	switch (facts.kind) {
		case 'sent':
		case 'queued':
			return facts.offersSwitch;
		case 'activated':
			return true;
		case 'switching':
		case 'back':
			return false;
	}
};

// Every name the line must say word for word: a worded line that drops or changes one is not used.
export const listFollowUpLabels = (facts: FollowUpFacts): string[] => {
	switch (facts.kind) {
		case 'queued':
			return [];
		case 'back':
			return [facts.label, ...facts.skipped];
		case 'sent':
		case 'switching':
		case 'activated':
			return [facts.label];
	}
};
