// The settings of the Voice OS tab, one list: each row of the Settings card and the card it opens
// beside. Nothing secret is here or in the pane's data: keys and pairing links stay in the card
// that shows them.
import type { ApiMachine } from '../../../api/schema.js';
import type { VoiceKeyName } from '../../../shared/voice-keys.js';
import { canDictate, canTalk } from '../../../shared/voice-keys.js';
import { countOf } from '../../count.js';
import type { OpeningPage } from '../../home/prefs.js';
import { isOffline, machineTitle, type Tone } from '../look.js';

export const SECTION_IDS = ['phone', 'voice', 'say', 'opening', 'machines', 'discord'] as const;

export type SectionId = (typeof SECTION_IDS)[number];

export interface SettingsSection {
	id: SectionId;
	head: 'Voice OS' | 'crew';
	title: string;
	// Under the title of its own card.
	sub: string;
	// What asks for it.
	hint: string;
}

export const SECTIONS: SettingsSection[] = [
	{
		id: 'phone',
		head: 'Voice OS',
		title: 'Phone and tablet',
		sub: 'The same Voice OS, sized for its screen',
		hint: 'the code to scan, the phones signed in, Tailscale: “show the code for my phone”',
	},
	{
		id: 'voice',
		head: 'Voice OS',
		title: 'Voice',
		sub: 'Optional: everything else works without it',
		hint: 'the voice keys: “show the voice keys”',
	},
	{
		id: 'say',
		head: 'Voice OS',
		title: 'What you can say',
		sub: 'In your own words. These are examples',
		hint: 'examples of what to say: “what can I say”, “help”',
	},
	{
		id: 'opening',
		head: 'Voice OS',
		title: 'Opening crew',
		sub: 'What you see first, in this browser',
		hint: 'what crew opens on: Home, Voice OS or Chat',
	},
	{
		id: 'machines',
		head: 'crew',
		title: 'Machines',
		sub: 'Where your sessions run',
		hint: 'which machines are connected: “show the machines”',
	},
	{
		id: 'discord',
		head: 'crew',
		title: 'Discord',
		sub: 'Sessions post messages and files there when you ask',
		hint: 'where messages and images go: “discord settings”',
	},
];

export const sectionOf = (id: SectionId): SettingsSection =>
	SECTIONS.find((section) => section.id === id) ?? (SECTIONS[0] as SettingsSection);

export const OPENING_NAMES: Record<OpeningPage, string> = {
	home: 'Home',
	os: 'Voice OS',
	chat: 'Chat',
};

export interface RowLook {
	sub: string;
	// Left out: no state, so no dot either.
	tone?: Tone;
	state?: string;
}

export const describeVoice = (missing: readonly VoiceKeyName[]): RowLook => {
	const sub = 'Soniox, Jev, Anthropic';

	if (canTalk(missing)) {
		return { sub, tone: 'good', state: 'On' };
	}

	return canDictate(missing)
		? { sub, tone: 'good', state: 'Dictation only' }
		: { sub, tone: 'off', state: 'Not set up' };
};

// null: crew has not answered yet.
export const describePhones = (count: number | null): RowLook => ({
	sub: 'iPad, iPhone and Android',
	...(count ? { state: countOf(count, 'device') } : {}),
});

export const describeMachines = (machines: ApiMachine[]): RowLook => {
	const offline = machines.filter((machine) => isOffline(machines, machine.id)).length;

	return {
		sub: [null, ...machines.map((machine) => machine.id)]
			.map((id) => machineTitle(machines, id))
			.join(', '),
		...(offline > 0 ? { tone: 'off' as const, state: `${offline} offline` } : {}),
	};
};

const MACHINE_STATES: Record<ApiMachine['status'], { tone: Tone; state: string }> = {
	connected: { tone: 'good', state: 'Connected' },
	connecting: { tone: 'running', state: 'Connecting' },
	syncing: { tone: 'running', state: 'Catching up' },
	unreachable: { tone: 'off', state: 'Offline' },
	error: { tone: 'off', state: 'Offline' },
};

export const lookOfMachine = (machine: ApiMachine): { tone: Tone; state: string } =>
	MACHINE_STATES[machine.status];
