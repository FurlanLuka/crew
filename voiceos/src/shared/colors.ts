// A session's color: what the developer tells it apart by in Chat's sidebar. Browser-safe.

// Six digits and nothing else: it lands in the page's CSS as it is.
export const SESSION_COLOR_PATTERN = /^#[0-9a-f]{6}$/;

// Blue, amber, green and red are left out: on the page they already mean needs you, working, done and failed.
export const COLOR_PRESETS = [
	{ name: 'Violet', color: '#a98bff' },
	{ name: 'Pink', color: '#f07fb8' },
	{ name: 'Teal', color: '#3fc6c6' },
	{ name: 'Sand', color: '#c9b18a' },
	{ name: 'Slate', color: '#94a3b8' },
] as const;

// As kept: lower case; null when it is no color.
export const toSessionColor = (raw: string): string | null => {
	const color = raw.toLowerCase();

	return SESSION_COLOR_PATTERN.test(color) ? color : null;
};
