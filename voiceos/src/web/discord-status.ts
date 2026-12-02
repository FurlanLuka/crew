// What Settings → Discord shows, from crew server discord status --json: pure, so each state is tested.
import { describeRefusal, isOk, type UseCrew } from './setup/api.js';

// crew server discord status --json: whether a bot is set up to post with.
export interface DiscordStatus {
	set_up: boolean;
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
