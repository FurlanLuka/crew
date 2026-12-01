// What 8.0 changed, said once on its first start on a Mac that ran 7.x: worktrees are workstreams,
// groups are gone (projects group them now), and what one session had waiting for another did not
// carry over. A 7.x Voice OS kept queues and held asks in memory only, so the restart into 8.0 is
// what dropped them: they cannot be listed by session after the fact, only said to be gone. The
// group names are read from the 7.x groups.json, which 8.0 never reads otherwise.
import { existsSync, readFileSync } from 'node:fs';
import { createLogger } from '../log.js';
import { writeJsonAtomic } from './json-file.js';

const log = createLogger('upgrade');

export interface UpgradeFacts {
	// A 7.x Voice OS ran here: its sessions file is there.
	hasRunBefore: boolean;
	groups: string[];
}

// The notice, or null on a fresh install. Pure.
export const describeUpgrade = ({ hasRunBefore, groups }: UpgradeFacts): string | null => {
	if (!hasRunBefore) {
		return null;
	}

	const lines = [
		'crew 8.0: worktrees are now workstreams — each one its repos, its checkout and one main session, with tasks beside it.',
		groups.length
			? `Groups are gone: workstreams group by project now. Yours were ${groups.join(', ')}.`
			: 'Groups are gone: workstreams group by project now.',
		'Messages one session had queued for another, and work asks waiting on your OK, did not carry over: sessions now open a task for that.',
	];

	return lines.join('\n');
};

const readGroupNames = (file: string): string[] => {
	try {
		const saved = JSON.parse(readFileSync(file, 'utf8')) as { groups?: { name?: unknown }[] };

		return (saved.groups ?? []).flatMap((group) =>
			typeof group.name === 'string' && group.name.trim() ? [group.name.trim()] : [],
		);
	} catch {
		return [];
	}
};

export interface ReadUpgradeNoticeParams {
	// Written once the notice is made: it is never made again.
	markerFile: string;
	sessionsFile: string;
	groupsFile: string;
}

// The notice for this start, once: the marker is written whether or not there was anything to say.
export const takeUpgradeNotice = ({
	markerFile,
	sessionsFile,
	groupsFile,
}: ReadUpgradeNoticeParams): string | null => {
	if (existsSync(markerFile)) {
		return null;
	}

	const notice = describeUpgrade({
		hasRunBefore: existsSync(sessionsFile),
		groups: readGroupNames(groupsFile),
	});

	try {
		writeJsonAtomic(markerFile, { shown: new Date().toISOString() });
	} catch (error) {
		log.warn('upgrade notice not recorded', { error: String(error) });
	}

	return notice;
};
