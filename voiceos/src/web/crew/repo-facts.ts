// What crew recorded about a repo, pure: one line per fact, one per dev server and one per binding.
// A binding is its name and where it comes from, never its value.
import { describeBindingSource } from './environment.js';
import type { CrewProject } from './types.js';

export interface RepoFact {
	key: string;
	label: string;
	value: string;
	// Nothing recorded: said, but quietly.
	isDim?: boolean;
}

const listServerFacts = (project: CrewProject): RepoFact[] => {
	const servers = project.dev_servers ?? [];

	if (servers.length === 0) {
		return [{ key: 'servers', label: 'Servers', value: 'none recorded', isDim: true }];
	}

	return servers.map((server) => ({
		key: `server ${server.name}`,
		label: 'Server',
		value: [
			`${server.name}: ${server.command}`,
			server.port ? `:${server.port}` : 'no port',
			server.dir ? `in ${server.dir}` : '',
		]
			.filter(Boolean)
			.join(' · '),
	}));
};

const listBindingFacts = (project: CrewProject): RepoFact[] => {
	const bindings = project.bindings ?? [];

	if (bindings.length === 0) {
		return [{ key: 'environment', label: 'Environment', value: 'nothing', isDim: true }];
	}

	return bindings.map((binding) => ({
		key: `binding ${binding.var} ${binding.server ?? ''}`,
		label: 'Environment',
		value: `${binding.var} ← ${describeBindingSource(binding.value)}${binding.server ? ` · ${binding.server} only` : ''}`,
	}));
};

// A label said once: the facts under it are more of the same.
const withoutRepeats = (facts: RepoFact[]): RepoFact[] =>
	facts.map((fact, index) =>
		fact.label === facts[index - 1]?.label ? { ...fact, label: '' } : fact,
	);

export const listRepoFacts = (project: CrewProject, workstreams: string[]): RepoFact[] =>
	withoutRepeats([
		project.remote
			? { key: 'source', label: 'From', value: project.remote }
			: { key: 'source', label: 'From', value: project.path ?? 'no git remote' },
		project.setup
			? { key: 'install', label: 'Install', value: project.setup }
			: { key: 'install', label: 'Install', value: 'worked out from the lockfile', isDim: true },
		...(project.env_cmd ? [{ key: 'env-cmd', label: 'Env command', value: project.env_cmd }] : []),
		...listServerFacts(project),
		...listBindingFacts(project),
		workstreams.length > 0
			? { key: 'workstreams', label: 'Used in', value: workstreams.join(', ') }
			: { key: 'workstreams', label: 'Used in', value: 'no workstream yet', isDim: true },
	]);

// Added and nothing more: how it installs and runs is still to be worked out.
export const isRepoSetUp = (project: CrewProject): boolean =>
	Boolean(project.setup || project.env_cmd || project.dev_servers?.length);
