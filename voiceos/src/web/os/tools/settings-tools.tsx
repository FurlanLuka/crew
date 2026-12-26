// Settings as cards: the list as the big one, a setting beside it. Their data says which machines
// there are and nothing else: keys, codes and phones are read by the cards themselves, so none of it
// reaches the session, voice or a log.
import { action, type MaybeAction, param, root } from '../workspace/define-tool.js';
import type { ActionSpec } from '../../../shared/os-protocol.js';
import { z } from 'zod';
import { SIDE, TOOL } from '../../../shared/os-tools.js';
import { ROOT_VOICE_KEYS } from '../root-ids.js';
import { SECTION_IDS, SECTIONS, sectionOf } from '../settings/sections.js';
import { SettingsCard } from '../settings/SettingsCard.js';
import { SettingsSectionCard } from '../settings/SettingsSectionCard.js';
import { crewAction, reposPage, workstreamsPage } from './crew-tools.js';
import { defineTool } from './kit.js';
import { needsAction } from './list-tools.js';
import { agentsAction } from './agents-tools.js';
import { openByRefActions } from './session-tools.js';

export const settingsSection = defineTool({
	name: TOOL.settingsSection,
	fields: z.object({ section: z.enum(SECTION_IDS) }),
	...SIDE,
	load: async () => ({}),
	describe: ({ fields }) => {
		const { title, sub } = sectionOf(fields.section);

		return {
			title,
			spokenTitle: `the ${title.toLowerCase()} settings`,
			subtitle: sub,
			context: { pane: `a card of settings: ${title}`, note: 'changed by clicking on the card' },
		};
	},
	actions: () => [crewAction()],
	component: SettingsSectionCard,
});

export const settingsActions = (): MaybeAction[] => [
	action('workstreams', 'Open the workstreams', workstreamsPage, {
		suggest: false,
		hint: 'every workstream and whether its dev servers run',
	}),
	action('repos', 'Open the repos', reposPage, { suggest: false, hint: 'every repo crew knows' }),
	...SECTIONS.map(({ id, title, hint }) =>
		action(`open:${id}`, `Open ${title}`, settingsSection.with({ section: id }), {
			placement: 'beside',
			suggest: false,
			hint,
		}),
	),
	crewAction(),
	needsAction(),
	agentsAction(),
	...openByRefActions(),
];

export const settings = defineTool({
	name: TOOL.settings,
	load: async () => ({}),
	describe: () => ({
		title: 'Settings',
		spokenTitle: 'the settings',
		subtitle: 'What crew holds and how it works. Ask Crew for anything else',
		context: { pane: 'settings', sections: SECTIONS.map((section) => section.title) },
	}),
	actions: settingsActions,
	component: SettingsCard,
});

export const SETTINGS_ROOTS = {
	settings: 'settings',
	voiceKeys: ROOT_VOICE_KEYS,
	section: 'settings_section',
} as const;

export const settingsRoots = (): ActionSpec[] => [
	root(SETTINGS_ROOTS.settings, 'Open the settings', settings, {
		hint: 'every setting: “settings”, “open the settings”',
	}),
	// A button's: a root is clicked only as the chip it is offered as, so it takes no words of its own.
	root(
		SETTINGS_ROOTS.voiceKeys,
		'Open the voice keys',
		settingsSection.with({ section: 'voice' }),
		{
			placement: 'beside',
			hint: 'only when the voice keys are asked for',
		},
	),
	root(SETTINGS_ROOTS.section, 'Open one of the settings', settingsSection, {
		placement: 'beside',
		params: {
			section: param.oneOf(SECTION_IDS, {
				description:
					'phone: the code to scan and the phones signed in; say: what can be said; network: addresses, ports and the dev proxy',
			}),
		},
		suggest: false,
		hint: 'one setting named: “show the code for my phone”, “what can I say”, “show the machines”, “discord settings”',
	}),
];
