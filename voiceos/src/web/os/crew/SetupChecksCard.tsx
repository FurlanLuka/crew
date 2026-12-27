// What Crew sets up now, beside its conversation: each check a repo and its workstream go through, live
// from crew, and what to do about one that failed.
import { LOCAL_MACHINE } from '../../../shared/machine-ref.js';
import { SETUP_REF } from '../../../shared/machine-ref.js';
import { useCrew } from '../../crew/api.js';
import { DOT_BY_STATE } from '../../crew/runner-rows.js';
import { listRepoChecks, listWorkstreamChecks, type SetupCheck } from '../../crew/setup-checks.js';
import type {
	CrewCheckStatus,
	CrewProject,
	CrewSetupStatus,
	CrewWorkstream,
} from '../../crew/types.js';
import { isWorking, machineTitle } from '../look.js';
import { useOverview } from '../os-context.js';
import { SideFrame } from '../SideFrame.js';
import { useResource } from '../use-os.js';
import { describeFixRequest, describeRepoFix, useAskCrew } from './ask-crew.js';
import { useSetupJob } from './use-crew-setup.js';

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

interface PartProps {
	machine: string;
	name: string;
	pool: CrewProject[] | null;
	isCrewWorking: boolean;
}

const RepoChecks = ({ machine, name, pool, isCrewWorking }: PartProps) => {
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

const WorkstreamChecks = ({ machine, name: ref, pool }: PartProps) => {
	const { machines, workstreams } = useOverview();
	const { send, isAsked } = useAskCrew();
	const list = useCrew<CrewWorkstream[]>(
		machine,
		{ type: 'ls_workstreams', project: ref.split('/')[0] ?? ref },
		{ pollMs: POLL_MS },
	);
	const row = list.data?.find((each) => each.ref === ref) ?? null;
	const status = useCrew<CrewSetupStatus>(
		machine,
		row?.installing ? { type: 'setup_status', ref } : null,
		{ pollMs: POLL_MS },
	);
	const fullRef = machine === LOCAL_MACHINE ? ref : `${machine}:${ref}`;
	const names = row?.repos.map((repo) => repo.name) ?? [];

	return (
		<Checks
			name={ref}
			checks={listWorkstreamChecks({
				row,
				status: status.data,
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
	const isCrewWorking = job?.isCurrent === true && crew !== null && isWorking(crew);

	return (
		<SideFrame label="Checks">
			{job?.repos.map((name) => (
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
					name={job.ref}
					pool={pool.data}
					isCrewWorking={isCrewWorking}
				/>
			)}
			{!job && <div className="os-item c-dim">Crew is not setting anything up now.</div>}
		</SideFrame>
	);
};
