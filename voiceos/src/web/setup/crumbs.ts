// Set up's breadcrumbs, pure: the trail after the machine's name, and where Esc goes. The router's
// page names are older than the words: a 'worktree' page is a workstream, 'workspace' a project,
// 'project' a repo.
import { BOARD, type SetupPage } from '../router.js';

export interface Crumb {
	label: string;
	// The page a click goes to; none for the current page.
	page?: SetupPage;
}

const repos = (): Crumb => ({ label: 'Repos', page: { page: 'board', tab: 'projects' } });
const workstreams = (): Crumb => ({ label: 'Workstreams', page: BOARD });
// A project is only a name: its crumb is the board, where its workstreams are grouped.
const projectCrumb = (name: string): Crumb => ({ label: name, page: BOARD });
const repoCrumb = (name: string): Crumb => ({ label: name, page: { page: 'project', name } });

const workstreamCrumbs = (ref: string, here?: string): Crumb[] => {
	const [project = ref, workstream = ref] = ref.split('/');

	return here
		? [
				projectCrumb(project),
				{ label: workstream, page: { page: 'worktree', ref } },
				{ label: here },
			]
		: [projectCrumb(project), { label: workstream }];
};

// The trail after the machine's name, following the structure (not the click history).
export const crumbsFor = (page: SetupPage): Crumb[] => {
	switch (page.page) {
		case 'board':
		// A project's own address shows the board.
		case 'workspace':
		case 'workspace-edit':
			return [];
		case 'chat':
			return [{ label: 'Setup with Claude' }];
		case 'project':
			return [repos(), { label: page.name }];
		case 'project-new':
			return [repos(), { label: 'Add repo' }];
		case 'project-edit':
			return [repos(), repoCrumb(page.name), { label: 'Edit setup' }];
		case 'check':
			return [repos(), repoCrumb(page.name), { label: 'Check' }];
		case 'workspace-new':
		case 'worktree-new':
			return [workstreams(), { label: 'New workstream' }];
		case 'duplicate':
			return workstreamCrumbs(page.ref, 'New like this');
		case 'worktree':
			return workstreamCrumbs(page.ref);
		case 'rename':
			return workstreamCrumbs(page.ref, 'Rename');
		case 'machine':
			return [{ label: 'Connection' }];
		case 'machine-new':
			return [{ label: 'Add a machine' }];
		case 'settings':
			return [{ label: 'Settings' }];
		case 'import':
			return [{ label: 'Settings', page: { page: 'settings' } }, { label: 'Import' }];
		case 'export':
			return [{ label: 'Settings', page: { page: 'settings' } }, { label: 'Export' }];
	}
};

// Esc goes up one: the crumb before the current page, or the board.
export const pageAbove = (page: SetupPage): SetupPage | null => {
	if (page.page === 'board') {
		return null;
	}

	const trail = crumbsFor(page);
	const above = trail.at(-2)?.page;

	return above ?? BOARD;
};
