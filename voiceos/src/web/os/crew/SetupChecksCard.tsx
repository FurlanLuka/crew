// What Crew sets up now, beside its conversation: each check a repo and its workstream go through, live
// from crew, and what to do about one that failed.
import { useEffect, useRef } from 'react';
import { LOCAL_MACHINE, SETUP_REF } from '../../../shared/machine-ref.js';
import { useCrew } from '../../crew/api.js';
import { DOT_BY_STATE } from '../../crew/runner-rows.js';
import { listRepoChecks, listWorkstreamChecks, type SetupCheck } from '../../crew/setup-checks.js';
import { isRowOf } from '../../crew/setup-job.js';
import type {
	CrewCheckStatus,
	CrewProject,
	CrewSetupStatus,
	CrewWorkstream,
} from '../../crew/types.js';
import { machineTitle } from '../look.js';
import { useOverview, usePane } from '../os-context.js';
import { SideFrame } from '../SideFrame.js';
import { useResource } from '../use-os.js';
import { describeFixRequest, describeRepoFix, useAskCrew } from './ask-crew.js';
import { isJobBusy, useSetupJob } from './use-crew-setup.js';

const POLL_MS = 2_000;

interface ChecksProps {
	name: string;
	checks: SetupCheck[];
	isAsked: boolean;
	onFix: (headline: string) => void;
}

const Checks = ({ name, checks, isAsked, onFix }: ChecksProps) => {
	const failed = checks.find((check) => check.state === 'failed');

	return (
		<section className="os-item setup-checks" aria-label={name}>
			<b>{name}</b>
			<ul>
				{checks.map(({ id, title, state, says }) => (
					<li key={id} data-check={id} data-state={state}>
						<span className={`dot ${DOT_BY_STATE[state]}`} aria-hidden="true" />
						<span>
							{title}
							<small className={state === 'failed' ? 'c-crit' : undefined}>{says}</small>
						</span>
					</li>
				))}
			</ul>
			{failed && (
				<button
					type="button"
					className="btn sm"
					disabled={isAsked}
					onClick={() => onFix(`${failed.title}: ${failed.says}`)}
				>
					{isAsked ? 'Asked Crew' : 'Ask Crew to fix it'}
				</button>
			)}
		</section>
	);
};

interface RepoChecksProps {
	machine: string;
	name: string;
	pool: CrewProject[] | null;
	isCrewWorking: boolean;
}

const RepoChecks = ({ machine, name, pool, isCrewWorking }: RepoChecksProps) => {
	const { machines } = useOverview();
	const { send, isAsked } = useAskCrew();
	const status = useCrew<CrewCheckStatus>(
		machine,
		{ type: 'check_status', project: name },
		{ pollMs: POLL_MS },
	);

	return (
		<Checks
			name={name}
			checks={listRepoChecks({ name, pool, status: status.data, isCrewWorking })}
			isAsked={isAsked}
			onFix={(headline) =>
				void send(
					describeRepoFix({
						ref: name,
						machine,
						machineTitle: machineTitle(machines, machine),
						headline,
					}),
				)
			}
		/>
	);
};

interface WorkstreamChecksProps {
	machine: string;
	// As Crew's command named it.
	named: string;
	pool: CrewProject[] | null;
	isCrewWorking: boolean;
}

const WorkstreamChecks = ({ machine, named, pool, isCrewWorking }: WorkstreamChecksProps) => {
	const { machines, workstreams } = useOverview();
	const { send, isAsked } = useAskCrew();
	const list = useCrew<CrewWorkstream[]>(
		machine,
		{ type: 'ls_workstreams', project: named.split('/')[0] ?? named },
		{ pollMs: POLL_MS },
	);
	const row = list.data?.find((each) => isRowOf(each, named)) ?? null;
	const ref = row?.ref ?? named;
	const status = useCrew<CrewSetupStatus>(machine, row ? { type: 'setup_status', ref } : null, {
		pollMs: POLL_MS,
	});
	const fullRef = machine === LOCAL_MACHINE ? ref : `${machine}:${ref}`;
	const names = row?.repos.map((repo) => repo.name) ?? [];

	// Not read yet is no word on whether crew has it.
	if (list.data === null && list.isLoading) {
		return null;
	}

	return (
		<Checks
			name={ref}
			checks={listWorkstreamChecks({
				row,
				status: status.data,
				isCrewWorking,
				servers: workstreams.find((each) => each.ref === fullRef)?.servers ?? [],
				hasServers: (pool ?? []).some(
					(repo) => names.includes(repo.name) && (repo.dev_servers?.length ?? 0) > 0,
				),
			})}
			isAsked={isAsked}
			onFix={(headline) =>
				void send(
					describeFixRequest({
						ref,
						machine,
						machineTitle: machineTitle(machines, machine),
						headline,
					}),
				)
			}
		/>
	);
};

export const SetupChecksCard = () => {
	const crew = useResource({ kind: 'session', ref: SETUP_REF })?.data ?? null;
	const job = useSetupJob(crew);
	const machine = job?.machine ?? LOCAL_MACHINE;
	const pool = useCrew<CrewProject[]>(machine, job ? { type: 'ls_projects' } : null, {
		pollMs: POLL_MS,
	});
	const isReading = pool.data === null && pool.isLoading;
	const isCrewWorking = isJobBusy(job, crew);
	const { close } = usePane();
	const isHeld = job && pool.data ? pool.data.some((repo) => job.repos.includes(repo.name)) : null;
	const hadJob = useRef(false);
	const wasHeld = useRef(false);

	// What it showed was removed, by Crew or by anyone else: nothing is left to check.
	useEffect(() => {
		const isGone = job
			? wasHeld.current && isHeld === false && !isCrewWorking
			: hadJob.current && crew !== null;

		hadJob.current = job !== null;
		wasHeld.current = job !== null && (wasHeld.current || isHeld === true);

		if (isGone) {
			close();
		}
	}, [crew, job, isHeld, isCrewWorking, close]);

	return (
		<SideFrame label="Checks">
			{!isReading &&
				job?.repos.map((name) => (
					<RepoChecks
						key={name}
						machine={machine}
						name={name}
						pool={pool.data}
						isCrewWorking={isCrewWorking}
					/>
				))}
			{job?.ref && (
				<WorkstreamChecks
					key={job.ref}
					machine={machine}
					named={job.ref}
					pool={pool.data}
					isCrewWorking={isCrewWorking}
				/>
			)}
			{!job && <div className="os-item c-dim">Crew is not setting anything up now.</div>}
		</SideFrame>
	);
};
