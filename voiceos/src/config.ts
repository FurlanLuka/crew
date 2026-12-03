import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

export interface Paths {
	home: string;
	crewDir: string;
	voiceDir: string;
	tokenFile: string;
	sessionsFile: string;
	stateFile: string;
	logFile: string;
	debugNotesFile: string;
	debugAudioDir: string;
	viewFile: string;
	activeFile: string;
	// Read once, to migrate the pins into the active set.
	pinnedFile: string;
	namesFile: string;
	groupsFile: string;
	modesFile: string;
	handsFile: string;
	onboardedFile: string;
	// crew writes phones.json and tailscale.json; Voice OS writes phones-seen.json.
	phonesFile: string;
	phonesSeenFile: string;
	tailscaleFile: string;
	keysDir: string;
}

// Dictation's key, and the Voice OS tab's optional ones: genui is the browser key the page gets for
// the generative-ui session server, genuiAnnounce the server-only key news is posted with, anthropic
// what words that news (plain lines without it).
export interface Keys {
	soniox: string | null;
	genui: string | null;
	genuiAnnounce: string | null;
	anthropic: string | null;
}

// The files the keys are read from, by name: the key watcher reads again when one changes.
export const KEY_FILES: Record<keyof Keys, string> = {
	soniox: 'soniox.key',
	genui: 'genui.key',
	genuiAnnounce: 'genui-announce.key',
	anthropic: 'anthropic.key',
};

export const resolvePaths = (env: Record<string, string | undefined> = process.env): Paths => {
	const home = env.HOME || homedir();
	const crewDir = env.CREW_CONFIG_DIR || join(home, '.crew');
	const voiceDir = join(crewDir, 'voiceos');

	return {
		home,
		crewDir,
		voiceDir,
		tokenFile: join(voiceDir, 'token'),
		sessionsFile: join(voiceDir, 'sessions.json'),
		stateFile: join(voiceDir, 'state.json'),
		logFile: join(voiceDir, 'logs', 'voiceos.log'),
		debugNotesFile: join(voiceDir, 'logs', 'debug-notes.jsonl'),
		debugAudioDir: join(voiceDir, 'debug'),
		viewFile: join(voiceDir, 'view.json'),
		activeFile: join(voiceDir, 'active.json'),
		pinnedFile: join(voiceDir, 'pinned.json'),
		namesFile: join(voiceDir, 'names.json'),
		groupsFile: join(voiceDir, 'groups.json'),
		modesFile: join(voiceDir, 'modes.json'),
		handsFile: join(voiceDir, 'hands.json'),
		onboardedFile: join(voiceDir, 'onboarded.json'),
		phonesFile: join(voiceDir, 'phones.json'),
		phonesSeenFile: join(voiceDir, 'phones-seen.json'),
		tailscaleFile: join(voiceDir, 'tailscale.json'),
		keysDir: env.VOICEOS_KEYS_DIR || join(home, '.config', 'crew-voiceos'),
	};
};

const readTrimmedFile = (file: string): string | null => {
	try {
		const value = readFileSync(file, 'utf8').trim();

		return value || null;
	} catch {
		// A missing or unreadable file counts as no value.
		return null;
	}
};

export const loadKeys = (
	paths: Paths,
	env: Record<string, string | undefined> = process.env,
): Keys => {
	const read = (name: keyof Keys) => readTrimmedFile(join(paths.keysDir, KEY_FILES[name]));

	return {
		soniox: env.SONIOX_API_KEY || read('soniox'),
		genui: read('genui'),
		genuiAnnounce: read('genuiAnnounce'),
		anthropic: read('anthropic'),
	};
};

export const findMissingKeys = (keys: Keys, paths: Paths): string[] =>
	keys.soniox ? [] : [join(paths.keysDir, 'soniox.key')];

export const CLAUDE_MISSING = 'claude on PATH (install Claude Code, or set VOICEOS_CLAUDE_BIN)';

// What the page's setup sheet lists: the keys not set, and claude when it was not found
// (null; undefined is the SDK's own claude, run from source). Read again whenever a key changes;
// claude is only looked for at start, so its entry stays.
export interface MissingForParams {
	keys: Keys;
	paths: Paths;
	claudeBin: string | null | undefined;
}

export const missingFor = ({ keys, paths, claudeBin }: MissingForParams): string[] => [
	...findMissingKeys(keys, paths),
	...(claudeBin === null ? [CLAUDE_MISSING] : []),
];

export const ensureToken = (paths: Paths): string => {
	mkdirSync(paths.voiceDir, { recursive: true, mode: 0o700 });

	if (!existsSync(paths.tokenFile)) {
		writeFileSync(paths.tokenFile, randomBytes(32).toString('hex'), { mode: 0o600 });
	}

	// The token is the web UI's only credential: a looser mode is tightened, never trusted.
	if ((statSync(paths.tokenFile).mode & 0o077) !== 0) {
		chmodSync(paths.tokenFile, 0o600);
	}

	const token = readTrimmedFile(paths.tokenFile);

	if (!token) {
		const freshToken = randomBytes(32).toString('hex');

		writeFileSync(paths.tokenFile, freshToken, { mode: 0o600 });

		return freshToken;
	}

	return token;
};

export const shouldRecordState = (env: Record<string, string | undefined>): boolean => {
	// Only the instance crew launched records its port and pid; a manual run must not overwrite it.
	return env.VOICEOS_RECORD_STATE === '1';
};
