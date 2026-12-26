// What this browser remembers about opening crew; storage can throw (private windows), so every read
// has a default and every write may quietly do nothing.
// The names are from when Chat was Voice OS: kept, so a saved choice still holds.
const ALWAYS_CHAT_KEY = 'crew.alwaysVoice';
const LAST_HALF_KEY = 'crew.lastHalf';

export type Half = 'chat' | 'setup' | 'os';

const read = (key: string): string | null => {
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
};

const write = (key: string, value: string): void => {
	try {
		localStorage.setItem(key, value);
	} catch {
		// Not remembered: Home still works, it just asks again.
	}
};

// What crew opens on: its Home, or straight into one half. Saved under the name "Always open Chat" had,
// so that choice still holds ('1'), and an earlier build reads the others as Home.
export const OPENINGS = ['home', 'os', 'chat'] as const;

export type OpeningPage = (typeof OPENINGS)[number];

const SAVED_OPENINGS: Record<OpeningPage, string> = { home: '0', os: 'os', chat: '1' };

export const readOpening = (): OpeningPage => {
	const saved = read(ALWAYS_CHAT_KEY);

	return OPENINGS.find((opening) => SAVED_OPENINGS[opening] === saved) ?? 'home';
};

export const writeOpening = (opening: OpeningPage): void =>
	write(ALWAYS_CHAT_KEY, SAVED_OPENINGS[opening]);

export const readAlwaysChat = (): boolean => readOpening() === 'chat';

export const writeAlwaysChat = (isOn: boolean): void => writeOpening(isOn ? 'chat' : 'home');

export const readLastHalf = (): Half => {
	const last = read(LAST_HALF_KEY);

	// Anything else, the 'voice' an earlier build saved for Chat included, is Chat.
	return last === 'setup' || last === 'os' ? last : 'chat';
};

export const writeLastHalf = (half: Half): void => write(LAST_HALF_KEY, half);

interface DecideOpeningParams {
	// A fresh load of / (not the crew mark, not a link to Home).
	isFreshHome: boolean;
	opening: OpeningPage;
	// null while crew's reads are on their way: nothing is decided yet.
	isFirstRun: boolean | null;
}

// The half a fresh load of / goes straight into, null for Home. On a first run Chat has nothing to
// show, so Home stays, and Home is the first run; Voice OS starts a session without a repo, so it opens.
export const decideOpening = ({
	isFreshHome,
	opening,
	isFirstRun,
}: DecideOpeningParams): 'os' | 'chat' | null =>
	!isFreshHome || isFirstRun === null || opening === 'home' || (isFirstRun && opening === 'chat')
		? null
		: opening;
