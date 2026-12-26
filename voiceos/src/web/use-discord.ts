// Discord as both settings pages show and change it: whether a bot is set up, the channel messages go
// to, and turning it off.
import { useState } from 'react';
import { noteCrewChange, useCrewChange } from './crew-changes.js';
import { LOCAL_MACHINE } from '../shared/machine-ref.js';
import { type DiscordStatus, type DiscordView, readDiscordView } from './discord-status.js';
import { type CrewReply, isOk, readCrewLine, runCrew, useCrew } from './setup/api.js';

export interface Discord {
	status: DiscordStatus | null;
	view: DiscordView;
	line: string | null;
	refresh: () => void;
	turnOff: () => Promise<void>;
}

export const useDiscord = (): Discord => {
	const status = useCrew<DiscordStatus>(LOCAL_MACHINE, { type: 'discord_status' });
	const [line, setLine] = useState<string | null>(null);

	useCrewChange('discord', status.refresh);

	return {
		status: status.data,
		view: readDiscordView(status),
		line,
		refresh: status.refresh,
		turnOff: async () => {
			const reply = await runCrew(LOCAL_MACHINE, { type: 'discord_off' });

			setLine(readCrewLine(reply) || (isOk(reply) ? 'Discord turned off.' : 'Not turned off.'));
			noteCrewChange('discord');
		},
	};
};

// crew server discord channels --json: where a message can go.
interface DiscordChannelRow {
	id: string;
	name: string;
	kind: 'text' | 'voice';
	is_voice: boolean;
	is_current: boolean;
}

// The voice channel itself is chosen as "voice": its chat stays where messages go if it is renamed.
const VOICE_CHAT = 'voice';

export interface DiscordChannels {
	options: { value: string; label: string }[];
	chosen: string;
	isSaving: boolean;
	// What the last pick said, or why the channels could not be read.
	line: string | null;
	choose: (channel: string) => Promise<void>;
}

// A server set up with only text channels offers only those; one with a voice channel, its chat too.
export const toChannelOptions = (
	rows: DiscordChannelRow[],
): Pick<DiscordChannels, 'options' | 'chosen'> => {
	const voice = rows.find((row) => row.is_voice);
	const current = rows.find((row) => row.is_current);

	return {
		options: [
			...(voice || rows.length === 0
				? [
						{
							value: VOICE_CHAT,
							label: voice ? `${voice.name}'s chat` : "the voice channel's chat",
						},
					]
				: []),
			...rows
				.filter((row) => row.kind === 'text')
				.map((row) => ({ value: row.id, label: `#${row.name}` })),
		],
		chosen: current && !current.is_voice ? current.id : voice ? VOICE_CHAT : (current?.id ?? ''),
	};
};

const refusalOf = (reply: CrewReply | null): string | null =>
	reply && !isOk(reply) ? readCrewLine(reply) : null;

export const useDiscordChannels = (): DiscordChannels => {
	const channels = useCrew<DiscordChannelRow[]>(LOCAL_MACHINE, { type: 'discord_channels' });
	const [line, setLine] = useState<string | null>(null);
	const [isSaving, setIsSaving] = useState(false);

	return {
		...toChannelOptions(channels.data ?? []),
		isSaving: isSaving || !channels.data?.length,
		line: line ?? refusalOf(channels.reply),
		choose: async (channel) => {
			setIsSaving(true);
			const reply = await runCrew(LOCAL_MACHINE, { type: 'discord_text_channel', channel });
			setIsSaving(false);
			setLine(readCrewLine(reply) || (isOk(reply) ? 'Saved.' : 'Not saved.'));
			channels.refresh();
			noteCrewChange('discord');
		},
	};
};
