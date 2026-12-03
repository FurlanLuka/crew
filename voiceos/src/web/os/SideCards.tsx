// The card beside the big one, by what is open: the workstream's dev servers and their logs, its
// tasks, the saved tools, what needs you, and what ran beside the session. On a phone each is a
// bottom card, and logs and transcripts take the whole screen (SideFrame).
import { baseRef } from '../../shared/machine-ref.js';
import { LogsCard } from './LogsCard.js';
import type { Screen, Side } from './nav.js';
import { NeedsCard } from './NeedsCard.js';
import { useOverview } from './os-context.js';
import { RunsCard } from './RunsCard.js';
import { ServersCard } from './ServersCard.js';
import { TasksCard } from './TasksCard.js';
import { ToolsCard } from './ToolsCard.js';

interface SideCardProps {
	side: Side;
	screen: Screen;
}

export const SideCard = ({ side, screen }: SideCardProps) => {
	const overview = useOverview();

	if (side.kind === 'needs') {
		return <NeedsCard />;
	}

	// A list takes the room alone: only Needs you sits beside it.
	if (screen.kind !== 'session') {
		return null;
	}

	const workstream = baseRef(screen.ref);
	const label =
		overview.sessions.find((session) => session.ref === workstream)?.label ?? workstream;

	switch (side.kind) {
		case 'servers':
			return <ServersCard workstream={workstream} label={label} />;
		case 'logs':
			return <LogsCard workstream={workstream} label={label} server={side.server} />;
		case 'tasks':
			return <TasksCard workstream={workstream} label={label} />;
		case 'tools':
			return <ToolsCard workstream={workstream} />;
		case 'runs':
			return (
				<RunsCard
					sessionRef={side.ref ?? screen.ref}
					id={side.id}
					isOther={side.ref !== undefined}
				/>
			);
	}
};
