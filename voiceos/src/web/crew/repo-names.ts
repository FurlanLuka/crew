// A repo to add, pure: from a Git link or a folder, under a typed name or the one crew would give it.
import type { SetupCommand } from '../../crew/commands.js';

export const nameFromUrl = (url: string): string =>
	url
		.trim()
		.replace(/\/+$/, '')
		.split(/[/:]/)
		.at(-1)
		?.replace(/\.git$/, '') ?? '';

export const nameFromPath = (path: string): string =>
	path.trim().replace(/\/+$/, '').split('/').at(-1) ?? '';

interface PlanRepoParams {
	// A Git link, or a folder on that machine.
	source: string;
	// null: the one the source gives.
	name: string | null;
}

export interface RepoPlan {
	name: string;
	// null while the form is not one yet.
	command: SetupCommand | null;
}

const isFolderPath = (source: string): boolean => /^[~/.]/.test(source);

export const planRepo = ({ source, name: typed }: PlanRepoParams): RepoPlan => {
	const from = source.trim();
	const isPath = isFolderPath(from);
	const name = (typed ?? (isPath ? nameFromPath(from) : nameFromUrl(from))).trim();

	if (!from || !name) {
		return { name, command: null };
	}

	return {
		name,
		command: isPath
			? { type: 'add_project', name, path: from }
			: { type: 'add_project', name, url: from },
	};
};
