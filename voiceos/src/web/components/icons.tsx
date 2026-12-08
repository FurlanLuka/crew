// Small stroke icons shared by more than one component.
import type { ReactNode } from 'react';

export const PlusIcon = () => (
	<svg
		width="14"
		height="14"
		viewBox="0 0 16 16"
		fill="none"
		stroke="currentColor"
		strokeWidth="1.8"
		strokeLinecap="round"
		aria-hidden="true"
	>
		<path d="M8 3v10M3 8h10" />
	</svg>
);

export const LockIcon = () => (
	<svg
		className="lock-icon"
		width="12"
		height="12"
		viewBox="0 0 16 16"
		fill="none"
		stroke="currentColor"
		strokeWidth="1.6"
		aria-hidden="true"
	>
		<rect x="3" y="7" width="10" height="7" rx="1.5" />
		<path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
	</svg>
);

export const PencilIcon = () => (
	<svg
		width="12"
		height="12"
		viewBox="0 0 16 16"
		fill="none"
		stroke="currentColor"
		strokeWidth="1.6"
		strokeLinecap="round"
		strokeLinejoin="round"
		aria-hidden="true"
	>
		<path d="M10.5 2.5l3 3L6 13H3v-3z" />
	</svg>
);

// The box's mic: a dictation's words land in the box.
export const MicIcon = () => (
	<svg
		width="16"
		height="16"
		viewBox="0 0 16 16"
		fill="none"
		stroke="currentColor"
		strokeWidth="1.5"
		aria-hidden="true"
	>
		<rect x="6" y="2" width="4" height="8" rx="2" />
		<path d="M3.5 8a4.5 4.5 0 0 0 9 0M8 12.5V14" />
	</svg>
);

// A sub-agent: the badge beside a workstream row while its session has some running.
export const AgentIcon = () => (
	<svg
		width="12"
		height="12"
		viewBox="0 0 16 16"
		fill="none"
		stroke="currentColor"
		strokeWidth="1.5"
		strokeLinecap="round"
		aria-hidden="true"
	>
		<rect x="3" y="5" width="10" height="8" rx="2.5" />
		<path d="M8 2.5V5" />
		<path d="M6 9h.01M10 9h.01" strokeWidth="2" />
	</svg>
);

// A task row's controls (taskRowActions): one stroke weight and size, quiet like the agents badge.
const RowIcon = ({ children }: { children: ReactNode }) => (
	<svg
		width="13"
		height="13"
		viewBox="0 0 16 16"
		fill="none"
		stroke="currentColor"
		strokeWidth="1.6"
		strokeLinecap="round"
		strokeLinejoin="round"
		aria-hidden="true"
	>
		{children}
	</svg>
);

export const PlayIcon = () => (
	<RowIcon>
		<path d="M5 3.5v9l7.5-4.5z" />
	</RowIcon>
);

export const StopIcon = () => (
	<RowIcon>
		<rect x="4" y="4" width="8" height="8" rx="1.5" />
	</RowIcon>
);

// Handing over: the work goes back up to the main session.
export const HandOverIcon = () => (
	<RowIcon>
		<path d="M13 8H4M7.5 4.5L4 8l3.5 3.5" />
		<path d="M13 4v8" />
	</RowIcon>
);

export const CloseIcon = () => (
	<RowIcon>
		<path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
	</RowIcon>
);

export const ReopenIcon = () => (
	<RowIcon>
		<path d="M3.5 8a4.5 4.5 0 1 0 1.4-3.3" />
		<path d="M3.5 2.5v2.8h2.8" />
	</RowIcon>
);

export const MoreIcon = () => (
	<RowIcon>
		<path d="M3.5 8h.01M8 8h.01M12.5 8h.01" strokeWidth="2.4" />
	</RowIcon>
);
