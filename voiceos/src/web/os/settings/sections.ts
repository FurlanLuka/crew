// The settings, one list: each row of the Settings card and the card it opens
// beside. Nothing secret is here or in the pane's data: keys and pairing links stay in the card
// that shows them.
import type { ApiMachine } from '../../../api/schema.js';
import type { VoiceKeyName } from '../../../shared/voice-keys.js';
import { canDictate, canTalk } from '../../../shared/voice-keys.js';
import { countOf } from '../../count.js';
import type { UpdateState } from '../../crew/settings.js';
import { isOffline } from '../../../api/needs.js';
import { machineTitle, type Tone } from '../look.js';

export const SECTION_IDS = [
	'machines',
	'phone',
	'voice',
	'say',
	'discord',
	'updates',
	'backups',
	'network',
	'disk',
	'uninstall',
] as const;

export type SectionId = (typeof SECTION_IDS)[number];

export const SECTION_HEADS = ['Workspace', 'Chat', 'System'] as const;

export interface SettingsSection {
	id: SectionId;
	head: (typeof SECTION_HEADS)[number];
	title: string;
	// Under the title of its own card.
	sub: string;
	// What asks for it.
	hint: string;
}

export const SECTIONS: SettingsSection[] = [
	{
		id: 'machines',
		head: 'Workspace',
		title: 'Machines',
		sub: 'Where your sessions run',
		hint: 'the machines, adding or removing one: “show the machines”, “add a machine”',
	},
	{
		id: 'phone',
		head: 'Chat',
		title: 'Phone and tablet',
		sub: 'The same page, sized for its screen',
		hint: 'the code to scan, the phones signed in, Tailscale: “show the code for my phone”',
	},
	{
		id: 'voice',
		head: 'Chat',
		title: 'Voice',
		sub: 'Optional: everything else works without it',
		hint: 'the voice keys: “show the voice keys”',
	},
	{
		id: 'say',
		head: 'Chat',
		title: 'What you can say',
		sub: 'In your own words. These are examples',
		hint: 'examples of what to say: “what can I say”, “help”',
	},
	{
		id: 'discord',
		head: 'System',
		title: 'Discord',
		sub: 'Sessions post messages and files there when you ask',
		hint: 'where messages and images go: “discord settings”',
	},
	{
		id: 'updates',
		head: 'System',
		title: 'Updates',
		sub: 'New releases of crew',
		hint: 'crew’s version and its next release: “is there an update”',
	},
	{
		id: 'backups',
		head: 'System',
		title: 'Backups',
		sub: "crew's records, never your checkouts",
		hint: 'backups of crew and going back to one: “show the backups”',
	},
	{
		id: 'network',
		head: 'System',
		title: 'Addresses and proxy',
		sub: 'How other devices reach your dev servers',
		hint: 'the server address, the domain, the ports and the dev proxy',
	},
	{
		id: 'disk',
		head: 'System',
		title: 'Disk',
		sub: 'What crew can clear',
		hint: 'the trash and what crew left behind: “empty the trash”',
	},
	{
		id: 'uninstall',
		head: 'System',
		title: 'Uninstall crew',
		sub: 'Stops everything crew runs',
		hint: 'only when asked to uninstall crew',
	},
];

export const sectionOf = (id: SectionId): SettingsSection =>
	SECTIONS.find((section) => section.id === id) ?? (SECTIONS[0] as SettingsSection);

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

// A release to install, or one that waits for its restart; else what the row is for.
export const describeUpdates = (update: UpdateState | null): RowLook => {
	const sub = 'New releases of crew';

	if (update?.kind === 'available') {
		return { sub, tone: 'needs', state: `${update.latest} is out` };
	}

	return update?.kind === 'restart' ? { sub, tone: 'needs', state: 'Restart to finish' } : { sub };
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
