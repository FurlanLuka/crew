// The card beside the Settings list: one setting. Each keeps its own state here, on the page: nothing
// it shows is reported to the session.
import type { ToolViewProps } from '../workspace/define-tool.js';
import type { ComponentType } from 'react';
import { BackupSettings } from './BackupSettings.js';
import { DiscordSettings } from './DiscordSettings.js';
import { DiskSettings } from './DiskSettings.js';
import { NetworkSettings } from './NetworkSettings.js';
import { UninstallSettings } from './UninstallSettings.js';
import { UpdateSettings } from './UpdateSettings.js';
import { MachinesSettings } from './MachinesSettings.js';
import { PhoneSettings } from './PhoneSettings.js';
import { SaySettings } from './SaySettings.js';
import { sectionOf, type SectionId } from './sections.js';
import { SideFrame } from '../SideFrame.js';
import { VoiceSettings } from './VoiceSettings.js';

const BODIES: Record<SectionId, ComponentType> = {
	phone: PhoneSettings,
	voice: VoiceSettings,
	say: SaySettings,
	machines: MachinesSettings,
	discord: DiscordSettings,
	updates: UpdateSettings,
	backups: BackupSettings,
	network: NetworkSettings,
	disk: DiskSettings,
	uninstall: UninstallSettings,
};

export const SettingsSectionCard = ({ fields }: ToolViewProps<object, { section: SectionId }>) => {
	const Body = BODIES[fields.section];

	return (
		<SideFrame label={sectionOf(fields.section).title}>
			<Body />
		</SideFrame>
	);
};
