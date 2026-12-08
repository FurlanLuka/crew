// What 8.0 changed, shown once on its first start on a Mac that ran 7.x: workspaces are projects and
// worktrees workstreams, the 7.x setup was backed up first (and how to go back), and what one
// session had waiting for another did not carry over. A 7.x Voice OS kept queues and held asks in
// memory only, so the restart into 8.0 is what dropped them: they cannot be listed by session after
// the fact, only said to be gone. Groups carry over unchanged (groups.json), so the notice is silent
// on them. Voice is gone in this build: the page is typed to, and its mic only dictates.
import { existsSync, readFileSync } from 'node:fs';
import { createLogger } from '../log.js';
import { writeJsonAtomic } from './json-file.js';

const log = createLogger('upgrade');

export interface UpgradeFacts {
	// A 7.x Voice OS ran here: its sessions file is there.
	hasRunBefore: boolean;
}

// The notice, or null on a fresh install. Pure.
export const describeUpgrade = ({ hasRunBefore }: UpgradeFacts): string | null => {
	if (!hasRunBefore) {
		return null;
	}

	const lines = [
		'crew 8.0: workspaces are now projects, and worktrees are workstreams — each one its repos, its checkout and one main session, with tasks beside it.',
		'crew backed up your 7.x setup first: Settings → Backups → Restore goes back to it.',
		'Messages one session had queued for another, and work asks waiting on your OK, did not carry over: sessions now open a task for that.',
		'Voice is gone in this build: type to a session, or dictate into its box with the mic.',
	];

	return lines.join('\n');
};

// An early 8.0 build said groups were gone; a notice it saved and nobody read yet loses that line.
const isGroupsGoneLine = (line: string): boolean =>
	line.startsWith('Your groups (') || line.startsWith('Groups are gone');

const withoutGroupsGone = (text: string): string =>
	text
		.split('\n')
		.filter((line) => !isGroupsGoneLine(line))
		.join('\n');

export interface ReadUpgradeNoticeParams {
	// Holds the notice until it is read: a restart before the developer opens the page (a dev push
	// restarts twice) must not lose it.
	markerFile: string;
	sessionsFile: string;
}

interface Marker {
	shown: string;
	text: string | null;
	dismissed: boolean;
}

const readMarker = (file: string): Marker | null => {
	try {
		const saved = JSON.parse(readFileSync(file, 'utf8')) as Partial<Marker>;

		return {
			shown: String(saved.shown ?? ''),
			text: typeof saved.text === 'string' ? withoutGroupsGone(saved.text) : null,
			// A marker without the field is the first version's, written when the notice was made.
			dismissed: saved.dismissed ?? saved.text === undefined,
		};
	} catch {
		return null;
	}
};

// The notice for this start: made once, on the first 8.0 start, then said on every start until it
// is dismissed.
export const takeUpgradeNotice = ({
	markerFile,
	sessionsFile,
}: ReadUpgradeNoticeParams): string | null => {
	if (existsSync(markerFile)) {
		const marker = readMarker(markerFile);

		return marker && !marker.dismissed ? marker.text : null;
	}

	const notice = describeUpgrade({ hasRunBefore: existsSync(sessionsFile) });

	try {
		writeJsonAtomic(markerFile, {
			shown: new Date().toISOString(),
			text: notice,
			dismissed: notice === null,
		});
	} catch (error) {
		log.warn('upgrade notice not recorded', { error: String(error) });
	}

	return notice;
};

// The developer read it: never said again.
export const dismissUpgradeNotice = (markerFile: string): void => {
	const marker = readMarker(markerFile);

	try {
		writeJsonAtomic(markerFile, {
			shown: marker?.shown ?? new Date().toISOString(),
			text: marker?.text ?? null,
			dismissed: true,
		});
	} catch (error) {
		log.warn('upgrade notice dismissal not recorded', { error: String(error) });
	}
};
