// Where a tab lands in the top bar, by drag or Alt+arrow: pure, over what the bar draws.

// A session tab: what is dragged, and what it is dropped on.
export interface BarItem {
	kind: 'session';
	ref: string;
}

export type DropZone = 'before' | 'after';

export const readItemKey = (item: BarItem): string => item.ref;

// The nearer half of a tab says which side of it the dragged one lands.
export const readDropZone = (offset: number, width: number): DropZone => {
	const at = width > 0 ? offset / width : 0;

	return at < 0.5 ? 'before' : 'after';
};

// Where a dragged item lands: just before the item it is over, or before the one after it. The
// dragged item itself is never the anchor; null is the end.
export const readDropTarget = (
	items: BarItem[],
	dragged: string,
	over: string,
	side: DropZone,
): string | null => {
	const at = items.findIndex((item) => readItemKey(item) === over);
	const target = items[at];

	if (!target) {
		return null;
	}

	if (side === 'before') {
		return target.ref;
	}

	const next = items.slice(at + 1).find((item) => readItemKey(item) !== dragged);

	return next ? next.ref : null;
};

// Alt+← / Alt+→: one tab along; null when it is already at that end.
export const readKeyMove = (
	items: BarItem[],
	key: string,
	step: -1 | 1,
): { before: string | null } | null => {
	const at = items.findIndex((item) => readItemKey(item) === key);

	if (at < 0 || (step < 0 && at === 0) || (step > 0 && at === items.length - 1)) {
		return null;
	}

	const landing = step < 0 ? items[at - 1] : items[at + 2];

	return { before: landing ? landing.ref : null };
};
