// What each key is for and where it comes from, said once: Settings → Keys and the Voice OS tab's own
// missing-keys card read it.
import type { KeyName } from './keys.js';

export interface KeyInfo {
	name: KeyName;
	title: string;
	// Everything it does, in Settings.
	what: string;
	// What the Voice OS tab needs it for.
	forTab: string;
	from: string;
	link?: string;
	placeholder: string;
	// crew asks the service before it saves this key (CheckKey); the others are saved as given.
	isChecked: boolean;
}

export const KEY_INFO: Record<KeyName, KeyInfo> = {
	soniox: {
		name: 'soniox',
		title: 'Soniox',
		what: 'dictation: your words, as text in the box. The Voice OS tab hears and speaks with it',
		forTab: 'hears you and speaks',
		from: 'your Soniox account',
		link: 'https://soniox.com',
		placeholder: 'Soniox API key',
		isChecked: true,
	},
	jev: {
		name: 'jev',
		title: 'Jev',
		what: 'the Voice OS tab: picks what your words do',
		forTab: 'picks what your words do',
		from: 'your TypeSafe account',
		placeholder: 'Jev API key',
		isChecked: false,
	},
	anthropic: {
		name: 'anthropic',
		title: 'Anthropic',
		what: 'the Voice OS tab: fills in names and answers, and writes its news (Claude API)',
		forTab: 'fills in names and answers, and writes the news',
		from: 'the Anthropic Console',
		link: 'https://console.anthropic.com',
		placeholder: 'Anthropic API key',
		isChecked: true,
	},
};
