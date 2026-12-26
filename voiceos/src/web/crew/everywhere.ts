// The Workstreams and Repos pages' rows, pure: what every machine answered, merged. A ref carries its
// machine, so the same name on two machines is two rows.
import { LOCAL_MACHINE, refOn } from '../../shared/machine-ref.js';
import { countOf } from '../count.js';
import { describeRefusal, isOk } from './api.js';
import { describeServer, readCheckFailure } from './derive.js';
import type { MachineRead } from './use-crew-everywhere.js';
import type { CrewProject, CrewWorkstream, CrewWorktree } from './types.js';
import {
	describeRepos,
	listProjectWorkstreams,
	readWorkstreamName,
	readWorkstreamState,
	type WorkstreamState,
} from './workstreams.js';

export interface CrewMachine {
	// LOCAL_MACHINE for this Mac.
	id: string;
	title: string;
	isOffline: boolean;
}

export interface CrewRow {
	// The ref with its machine: vm1:store-front/main, vm1:signals.
	id: string;
	title: string;
	sub: string;
	state?: WorkstreamState;
}

export interface CrewRowGroup {
	head: string;
	rows: CrewRow[];
}

export const titleOf = (machines: CrewMachine[], id: string): string =>
	machines.find((machine) => machine.id === id)?.title ?? id;

// By project, whichever machine a workstream is on; another machine is named first on its row,
// where a phone does not cut it.
export const groupWorkstreams = (
	reads: MachineRead<CrewWorkstream[]>[],
	machines: CrewMachine[],
): CrewRowGroup[] => {
	const groups = new Map<string, CrewRow[]>();

	for (const { machine, data } of reads) {
		for (const row of listProjectWorkstreams(data ?? [])) {
			const rows = groups.get(row.project) ?? [];

			rows.push({
				id: refOn(machine, row.ref),
				title: readWorkstreamName(row),
				sub: [machine === LOCAL_MACHINE ? '' : titleOf(machines, machine), describeRepos(row)]
					.filter(Boolean)
					.join(' · '),
				state: readWorkstreamState(row),
			});
			groups.set(row.project, rows);
		}
	}

	return [...groups].map(([head, rows]) => ({ head, rows }));
};

interface DescribeWorkstreamsParams {
	groups: CrewRowGroup[];
	reads: MachineRead<unknown>[];
}

// The Workstreams page's line. What crew recorded, and what the last check of its servers saw, so it
// never says that all is well.
export const describeWorkstreams = ({ groups, reads }: DescribeWorkstreamsParams): string => {
	const rows = groups.flatMap((group) => group.rows);
	const failed = countFailed(groups);
	const running = rows.filter((row) => row.state?.kind === 'running').length;

	if (rows.length === 0) {
		if (reads.some((read) => read.reply === null)) {
			return 'Reading…';
		}

		return isAllRead(reads)
			? 'A set of repos to work in, with its own branches and dev servers'
			: 'Could not read them all';
	}

	return [
		countOf(rows.length, 'workstream'),
		running > 0 ? `${running} running` : '',
		failed > 0 ? `${countOf(failed, 'needs', 'need')} a look` : '',
	]
		.filter(Boolean)
		.join(' · ');
};

interface GroupReposParams {
	repos: MachineRead<CrewProject[]>[];
	// Kept checks are listed among these: a repo whose check failed.
	worktrees: MachineRead<CrewWorktree[]>[];
	machines: CrewMachine[];
}

const describeRepoServers = (project: CrewProject): string =>
	(project.dev_servers ?? []).map(describeServer).join(', ') || 'no dev servers recorded';

export const groupRepos = ({ repos, worktrees, machines }: GroupReposParams): CrewRowGroup[] =>
	repos
		.map(({ machine, data }): CrewRowGroup => {
			const kept = worktrees.find((read) => read.machine === machine)?.data ?? [];

			return {
				head: titleOf(machines, machine),
				rows: (data ?? []).map((project) => ({
					id: refOn(machine, project.name),
					title: project.name,
					sub: describeRepoServers(project),
					...(readCheckFailure(project.name, kept)
						? { state: { kind: 'failed' as const, text: 'Check failed' } }
						: {}),
				})),
			};
		})
		.filter((group) => group.rows.length > 0);

// Why a machine has no rows here: out of reach, or crew's own refusal there.
export const listUnread = (reads: MachineRead<unknown>[], machines: CrewMachine[]): string[] =>
	machines.flatMap((machine) => {
		if (machine.isOffline) {
			return [`${machine.title} is offline`];
		}

		const reply = reads.find((read) => read.machine === machine.id)?.reply;

		return reply && !isOk(reply) ? [`${machine.title}: ${describeRefusal(reply)}`] : [];
	});

// Whether every machine asked has said what it holds: only then is an empty page crew having nothing.
export const isAllRead = (reads: MachineRead<unknown>[]): boolean =>
	reads.every((read) => read.data !== null);

export const countFailed = (groups: CrewRowGroup[]): number =>
	groups.flatMap((group) => group.rows).filter((row) => row.state?.kind === 'failed').length;
