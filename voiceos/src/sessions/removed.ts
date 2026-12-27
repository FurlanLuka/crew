// A workstream removed from crew ends its session here, and one renamed takes its conversation along.
// Missing from a listing proves nothing (a file crew could not read, a listing that was overtaken), so crew
// is asked about each one by name first.
import type { WorktreeInfo } from '../shared/protocol.js';
import type { CrewAdapter } from '../crew/adapter.js';
import { createLogger } from '../log.js';
import type { Gone } from '../shared/crew-lines.js';
import type { SessionManager } from './manager.js';

const log = createLogger('removed');

interface RemovedSweepOptions {
	// The workstreams with something kept here: a running session, or a conversation's record.
	listHeld: () => string[];
	// crew's own word that it has no such workstream; null: it has, or did not say.
	readGone: (ref: string) => Promise<Gone | null>;
	end: (ref: string, gone: Gone) => void;
	onEnded?: () => void;
}

export type RemovedSweep = (listed: Pick<WorktreeInfo, 'ref'>[]) => Promise<void>;

/** Run after each listing crew answered; one at a time, since each question starts a crew. */
export const createRemovedSweep = ({
	listHeld,
	readGone,
	end,
	onEnded,
}: RemovedSweepOptions): RemovedSweep => {
	let isSweeping = false;

	// Whether it was there to end: one that cannot be asked about, or ended, never holds the others back.
	const endIfGone = async (ref: string): Promise<boolean> => {
		try {
			const gone = await readGone(ref);

			if (!gone) {
				return false;
			}

			log.info('workstream gone: its session ends', { ref, movedTo: gone.movedTo });
			end(ref, gone);

			return true;
		} catch (error) {
			log.warn('a missing workstream was not settled', { ref, error: String(error) });

			return false;
		}
	};

	return async (listed) => {
		if (isSweeping) {
			return;
		}

		isSweeping = true;

		try {
			const known = new Set(listed.map((each) => each.ref));
			const missing = listHeld().filter((ref) => !known.has(ref));
			let hasEnded = false;

			for (const ref of missing) {
				hasEnded = (await endIfGone(ref)) || hasEnded;
			}

			if (hasEnded) {
				onEnded?.();
			}
		} catch (error) {
			log.warn('removed workstreams not looked for', { error: String(error) });
		} finally {
			isSweeping = false;
		}
	};
};

interface FollowRemovalsOptions {
	crew: Pick<CrewAdapter, 'readGone'>;
	// null: not made yet.
	readManager: () => Pick<SessionManager, 'listHeld' | 'endGone' | 'stopMisplaced'> | null;
	// Workstreams kept only on the page's side: a mode, a name, a place.
	listKept?: () => string[];
	onEnded?: () => void;
	// Its conversations go on under this name.
	onMoved?: (ref: string) => void;
}

/** What a machine does after each listing of its own crew's: the one wiring, for the main and a remote. */
export const followRemovals = ({
	crew,
	readManager,
	listKept = () => [],
	onEnded,
	onMoved,
}: FollowRemovalsOptions): RemovedSweep => {
	const sweep = createRemovedSweep({
		listHeld: () => {
			const manager = readManager();

			return manager ? [...new Set([...manager.listHeld(), ...listKept()])] : [];
		},
		readGone: (ref) => crew.readGone(ref),
		end: (ref, gone) => {
			readManager()?.endGone(ref, gone);

			if (gone.movedTo !== null) {
				onMoved?.(gone.movedTo);
			}
		},
		...(onEnded ? { onEnded } : {}),
	});

	return (listed) => {
		readManager()?.stopMisplaced();

		return sweep(listed);
	};
};
