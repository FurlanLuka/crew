// A session's color as the CSS reads it (os-rail.css): the sidebar's row and task line, and its card's
// head. Never a dot or a state's words, whose colors have meanings of their own.
import type { CSSProperties } from 'react';

export const colorStyle = (color: string | null): CSSProperties =>
	color === null ? {} : ({ '--session-color': color } as CSSProperties);
