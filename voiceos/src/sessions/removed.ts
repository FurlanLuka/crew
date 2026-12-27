// A workstream removed from crew ends its session here. Missing from a listing proves nothing (a file
// crew could not read, a listing that was overtaken), so crew is asked about each one by name first.
import type { WorktreeInfo } from '../shared/protocol.js';
import { createLogger } from '../log.js';

const log = createLogger('removed');

interface RemovedSweepOptions {
	// The workstreams with something kept here: a running session, or a conversation's record.
	listHeld: () => string[];
	// crew's own word that it has no such workstream.
	isRemoved: (ref: string) => Promise<boolean>;
	end: (ref: string) => void;
	onEnded?: () => void;
}

export type RemovedSweep = (listed: Pick<WorktreeInfo, 'ref'>[]) => Promise<void>;

/** Run after each listing crew answered; one at a time, since each question starts a crew. */
export const createRemovedSweep = ({
	listHeld,
	isRemoved,
	end,
	onEnded,
}: RemovedSweepOptions): RemovedSweep => {
	let isSweeping = false;

	return async (listed) => {
		if (isSweeping) {
			return;
		}

		isSweeping = true;

		try {
			const known = new Set(listed.map((each) => each.ref));
			let hasEnded = false;

			for (const ref of listHeld()) {
				if (!known.has(ref) && (await isRemoved(ref))) {
					log.info('workstream removed: its session ends', { ref });
					end(ref);
					hasEnded = true;
				}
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
