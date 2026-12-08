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

export const readAlwaysChat = (): boolean => read(ALWAYS_CHAT_KEY) === '1';

export const writeAlwaysChat = (isOn: boolean): void => write(ALWAYS_CHAT_KEY, isOn ? '1' : '0');

export const readLastHalf = (): Half => {
	const last = read(LAST_HALF_KEY);

	// Anything else, the 'voice' an earlier build saved for Chat included, is Chat.
	return last === 'setup' || last === 'os' ? last : 'chat';
};

export const writeLastHalf = (half: Half): void => write(LAST_HALF_KEY, half);

export interface ShouldOpenChatParams {
	// A fresh load of / (not the crew mark, not a link to Home).
	isFreshHome: boolean;
	isAlwaysChat: boolean;
	// null while crew's reads are on their way: nothing is decided yet.
	isFirstRun: boolean | null;
}

// "Always open Chat" applies to a fresh load of / only, and never on a first run: there is no
// session to open yet, so Home stays, and Home is the first run.
export const shouldOpenChat = ({
	isFreshHome,
	isAlwaysChat,
	isFirstRun,
}: ShouldOpenChatParams): boolean => isFreshHome && isAlwaysChat && isFirstRun === false;
