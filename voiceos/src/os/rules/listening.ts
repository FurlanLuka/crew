// "Stop listening" and "listen": voice stays on, and what is said meanwhile is for nobody.
import { plainOf, SOUNDS } from './direct.js';

export type ListeningCommand = 'stop' | 'listen';

const EXTRAS = new Set(['please', 'now', 'ok', 'okay', 'hey', 'again', ...SOUNDS]);

const COMMANDS = new Map<string, ListeningCommand>(
	Object.entries<ListeningCommand>({
		'stop listening': 'stop',
		'stop listening to me': 'stop',
		"don't listen": 'stop',
		'do not listen': 'stop',
		'pause listening': 'stop',
		listen: 'listen',
		'listen up': 'listen',
		'listen to me': 'listen',
		'start listening': 'listen',
		'start listening to me': 'listen',
		'resume listening': 'listen',
		'keep listening': 'listen',
		'you can listen': 'listen',
	}),
);

/** Only when it is all that was said: "stop listening on port 3000" is about something else. */
export const listeningCommandOf = (heard: string): ListeningCommand | null => {
	const words = plainOf(heard).split(' ');
	const isWord = (word: string): boolean => !EXTRAS.has(word);
	const first = words.findIndex(isWord);

	if (first < 0) {
		return null;
	}

	return COMMANDS.get(words.slice(first, words.findLastIndex(isWord) + 1).join(' ')) ?? null;
};
