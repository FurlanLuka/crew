// What this browser remembers about opening crew; storage can throw (private windows), so every read
// has a default and every write may quietly do nothing.
// The name is from when Chat was called Voice OS: kept, so a saved choice still holds.
const ALWAYS_CHAT_KEY = 'crew.alwaysVoice';
const LAST_HALF_KEY = 'crew.lastHalf';

export type Half = 'chat' | 'setup';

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

// What crew opens on: its Home, or straight into Chat.
export const OPENINGS = ['home', 'chat'] as const;

export type OpeningPage = (typeof OPENINGS)[number];

export const readOpening = (): OpeningPage => {
	const saved = read(ALWAYS_CHAT_KEY);

	// 'os': the Voice OS tab, which is Chat now.
	return saved === '1' || saved === 'os' ? 'chat' : 'home';
};

export const writeOpening = (opening: OpeningPage): void =>
	write(ALWAYS_CHAT_KEY, opening === 'chat' ? '1' : '0');

// Anything but Set up, the 'voice' and 'os' earlier builds saved included, is Chat.
export const readLastHalf = (): Half => (read(LAST_HALF_KEY) === 'setup' ? 'setup' : 'chat');

export const writeLastHalf = (half: Half): void => write(LAST_HALF_KEY, half);
