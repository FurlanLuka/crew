// What Settings → Discord shows, from crew server discord status --json: pure, so each state is tested.
import { describeRefusal, isOk, type UseCrew } from './setup/api.js';

// crew server discord status --json: whether a bot is set up to post with.
export interface DiscordStatus {
	set_up: boolean;
	config?: DiscordConfig;
}

// discord.json as crew reports it; a server set up with only a text channel has no voice channel.
interface DiscordConfig {
	channel_name?: string;
	guild_name?: string;
	text_channel_name?: string;
}

export type DiscordView =
	| { kind: 'loading' }
	| { kind: 'error'; line: string }
	| { kind: 'off' }
	| { kind: 'on' };

/** Loading and a failed read are their own states: neither offers Turn off, which needs a bot set up. */
export const readDiscordView = ({
	data,
	reply,
	isLoading,
}: Pick<UseCrew<DiscordStatus>, 'data' | 'reply' | 'isLoading'>): DiscordView => {
	if (data && typeof data.set_up === 'boolean') {
		return data.set_up ? { kind: 'on' } : { kind: 'off' };
	}

	if (isLoading || !reply) {
		return { kind: 'loading' };
	}

	return {
		kind: 'error',
		line: isOk(reply) ? 'crew answered something this page cannot read' : describeRefusal(reply),
	};
};

// Where crew server discord send posts: the picked text channel, else the voice channel's own chat.
export const describeDiscordTarget = (status: DiscordStatus | null): string => {
	const config = status?.config;
	const channel = config?.text_channel_name
		? `#${config.text_channel_name}`
		: config?.channel_name
			? `${config.channel_name}'s chat`
			: null;

	if (!channel) {
		return 'your Discord';
	}

	return config?.guild_name ? `${channel} on ${config.guild_name}` : channel;
};
