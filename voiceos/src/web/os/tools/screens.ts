// Which screen a pane is, pure: the address follows the big card, and a parked group's rail entry
// draws the screen its main pane shows. null: a pane with no address of its own (Needs you, a
// search, a card opened alone).
import type { Screen } from '../nav.js';
import { TOOL } from '../../../shared/os-tools.js';

export const screenOfPane = (pane: {
	tool: string;
	args: Record<string, unknown>;
}): Screen | null => {
	const ref = pane.args.ref;

	switch (pane.tool) {
		case TOOL.home:
			return { kind: 'home' };
		case TOOL.session:
		case TOOL.task:
			return typeof ref === 'string' && ref ? { kind: 'session', ref } : null;
		case TOOL.allTasks:
			return { kind: 'list', list: 'tasks' };
		case TOOL.sessions:
			return { kind: 'list', list: 'sessions' };
		case TOOL.workstreams:
		case TOOL.repos:
			return { kind: 'page', page: pane.tool };
		case TOOL.settings:
			return { kind: 'settings' };
		default:
			return null;
	}
};
