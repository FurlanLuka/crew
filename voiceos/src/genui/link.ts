// Where the Voice OS tab's generative-ui session server is, and what the page gets to reach it: the
// URL and the browser key. The key reaches the page on purpose: the session server binds a session
// to the origin that made it, so the key alone opens nothing elsewhere. The announce key never
// leaves Voice OS.
import type { Keys } from '../config.js';

export const GENUI_DEFAULT_URL = 'https://api.voiceos.lukafurlan.com';

export interface GenuiBrowserConfig {
	url: string;
	token: string;
	canSimulate?: true;
}

export const readGenuiUrl = (env: Record<string, string | undefined> = process.env): string =>
	(env.VOICEOS_GENUI_URL?.trim() || GENUI_DEFAULT_URL).replace(/\/+$/, '');

// null: no browser key, so the tab says how to set one.
export const toBrowserConfig = (
	keys: Pick<Keys, 'genui'>,
	url: string,
	canSimulate = false,
): GenuiBrowserConfig | null =>
	keys.genui
		? { url, token: keys.genui, ...(canSimulate ? { canSimulate: true as const } : {}) }
		: null;
