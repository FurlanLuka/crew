// When the Checks card has nothing left to show, pure: what it showed was removed, by Crew or by anyone else.
export interface Shown {
	hadJob: boolean;
	// A repo of it was on crew's list while the card was open.
	wasHeld: boolean;
}

export const NOTHING_SHOWN: Shown = { hadJob: false, wasHeld: false };

interface FoldShownParams {
	shown: Shown;
	hasJob: boolean;
	// null: crew's list was not read yet.
	isHeld: boolean | null;
	isCrewWorking: boolean;
	// Crew's own session was read.
	isCrewRead: boolean;
}

export const foldShown = ({
	shown,
	hasJob,
	isHeld,
	isCrewWorking,
	isCrewRead,
}: FoldShownParams): { next: Shown; isGone: boolean } => ({
	next: { hadJob: hasJob, wasHeld: hasJob && (shown.wasHeld || isHeld === true) },
	isGone: hasJob ? shown.wasHeld && isHeld === false && !isCrewWorking : shown.hadJob && isCrewRead,
});
