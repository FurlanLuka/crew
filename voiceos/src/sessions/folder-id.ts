// Which folder a path names now: a path outlives the folder it named, and a Claude left in a deleted one
// works on nothing.
import { statSync } from 'node:fs';

export interface FolderId {
	disk: string;
	bornMs: number;
	changedMs: number;
}

// null when there is none, or it cannot be read.
export const readFolderId = (path: string): FolderId | null => {
	try {
		const stats = statSync(path, { throwIfNoEntry: false });

		return stats
			? {
					disk: `${stats.dev}:${stats.ino}`,
					bornMs: stats.birthtimeMs,
					changedMs: stats.ctimeMs,
				}
			: null;
	} catch {
		return null;
	}
};

// A disk may give a new folder the number of the one just deleted: its birth tells them apart. Where a disk
// keeps none, it reads as 0 or as the last change, which moves with every file made in it. That is believed
// only of a folder that read so from the start: one just made reads the same on any disk.
export const isSameFolder = (before: FolderId, now: FolderId): boolean => {
	const hasNoBirth =
		now.bornMs === 0 || (before.bornMs === before.changedMs && now.bornMs === now.changedMs);

	return before.disk === now.disk && (before.bornMs === now.bornMs || hasNoBirth);
};
