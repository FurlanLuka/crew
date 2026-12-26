// A worktree's servers, and everything done to them, in one card: start, stop, restart and verify
// from its head; the list (its servers, or its projects while they install); a line opens its log
// beside the list. Verify and installs are followed here, not on a page of their own.
import { useState } from 'react';
import type { SetupCommand } from '../../crew/commands.js';
import { LOCAL_MACHINE } from '../../shared/machine-ref.js';
import { opensHere } from '../opens-here.js';
import { isOk, isRefusedRead, useCrew, useCrewAction } from './api.js';
import { ResultLine } from './common.js';
import { LogPane } from './LogPane.js';
import { DOT_BY_STATE, listRunnerRows } from './runner-rows.js';
import {
	CARD_ACTIONS,
	type CardAction,
	type CardMode,
	type LogTarget,
	actionCommand,
	describeHeadline,
	describeServerChip,
	isProjectList,
	listProjectLines,
	logCommandFor,
	pickStartTarget,
	readCardMode,
	withSmokeSteps,
} from './servers.js';
import type {
	CrewMember,
	CrewProject,
	CrewRoute,
	CrewSetupStatus,
	CrewSmoke,
	CrewWorktree,
} from './types.js';
import { type ServerLine, listServerLines } from './worktree.js';

const POLL_MS = 4000;
const RUNNER_POLL_MS = 2000;
const LOG_LINES = 200;

const SERVER_DOT: Record<ServerLine['state'], string> = {
	up: 'ok',
	died: 'ask',
	quiet: 'run',
	stopped: 'ring',
};

const MODE_DOT: Record<CardMode, string> = {
	stopped: 'ring',
	running: 'ok',
	died: 'ask',
	installing: 'run',
	verifying: 'run',
	'setup-failed': 'ask',
	'verify-failed': 'ask',
};

const ACTION_LABELS: Record<CardAction, string> = {
	start: 'Start',
	stop: 'Stop',
	restart: 'Restart',
	verify: 'Verify',
	'install-again': 'Install again',
};

interface ServerAddressProps {
	url: string | null;
	// This page can open it; else it is only said.
	isLink: boolean;
	// What a server with no address says instead.
	chip: string;
}

const ServerAddress = ({ url, isLink, chip }: ServerAddressProps) => {
	if (!url) {
		return <span className="chip">{chip}</span>;
	}

	const host = url.replace(/^https?:\/\//, '');

	return isLink ? (
		<a
			className="srv-url"
			href={url}
			target="_blank"
			rel="noopener noreferrer"
			onClick={(event) => event.stopPropagation()}
		>
			{host} ↗
		</a>
	) : (
		<span className="srv-url is-text">{host}</span>
	);
};

interface WorkstreamServersProps {
	machine: string;
	worktreeRef: string;
	row: CrewWorktree;
	members: CrewMember[];
	projects: CrewProject[];
	// The members and repos have not come yet: no servers listed says nothing.
	isReading: boolean;
	// Crew was just asked to fix it.
	isFixAsked: boolean;
	// "Ask Crew to fix it": what is wrong, as the card says it.
	onFix: (headline: string) => void;
	// "Ask Crew" for addresses that open from here.
	onReach: () => void;
	// Where the servers run, as the page names it.
	machineTitle: string;
	// After an action: the page reads the worktree again.
	onChanged: () => void;
}

export const WorkstreamServers = ({
	machine,
	worktreeRef: ref,
	row,
	members,
	projects,
	isReading,
	isFixAsked,
	onFix,
	onReach,
	machineTitle,
	onChanged,
}: WorkstreamServersProps) => {
	// While a runner works, followed; after a verify that failed with nothing running, read once: its
	// steps say which servers answered and which died.
	const isTried = !row.dev_running && (row.issues ?? []).some((issue) => issue.stage === 'smoke');
	const status = useCrew<CrewSetupStatus>(
		machine,
		row.installing || isTried ? { type: 'setup_status', ref } : null,
		row.installing ? { pollMs: RUNNER_POLL_MS } : {},
	);
	const checks = useCrew<CrewSmoke[]>(
		machine,
		row.dev_running ? { type: 'dev_check', ref } : null,
		{ pollMs: POLL_MS },
	);
	const routes = useCrew<CrewRoute[]>(
		machine,
		row.dev_running ? { type: 'dev_status', ref } : null,
		{ pollMs: POLL_MS },
	);
	const action = useCrewAction(machine);
	const [picked, setPicked] = useState<LogTarget | null>(null);
	const [isClosed, setIsClosed] = useState(false);
	const runnerStatus = row.installing ? status.data : null;
	// A try's verdicts stand for servers only while none runs: a live server's own state wins.
	const triedStatus = row.installing || isTried ? status.data : null;
	const plain = listServerLines({
		members,
		projects,
		checks: checks.data ?? [],
		routes: routes.data ?? [],
		worktreeRef: ref,
	});
	const lines = withSmokeSteps(plain, triedStatus);
	const mode = readCardMode({ row, status: runnerStatus, lines });
	const issue = row.issues?.[0];
	const target = isClosed ? null : (picked ?? pickStartTarget(mode, lines, issue));
	const projectLines = listProjectLines({
		runners: listRunnerRows(runnerStatus),
		members: members.map((member) => member.name),
		issue,
	});
	const headline = describeHeadline({ mode, lines, issue });
	// The list keeps what it had, so a read crew now refuses says so under it.
	const refused = [checks.reply, routes.reply, status.reply].find(isRefusedRead) ?? null;

	const run = async (command: SetupCommand) => {
		const reply = await action.run(command);

		onChanged();
		checks.refresh();
		routes.refresh();
		status.refresh();

		return reply;
	};

	const press = (pressed: CardAction) => {
		void run(actionCommand(pressed, ref, row.issues ?? []));
	};

	const open = (next: LogTarget) => {
		setPicked(next);
		setIsClosed(false);
	};

	const isOpen = (candidate: LogTarget): boolean =>
		target?.project === candidate.project && target?.server === candidate.server;

	const isRemote = machine !== LOCAL_MACHINE;
	const isLink = (url: string): boolean => opensHere({ url, isRemote, page: location });
	const isOutOfReach = lines.some((line) => line.url !== null && !isLink(line.url));
	const isBroken = mode === 'died' || mode === 'setup-failed' || mode === 'verify-failed';

	return (
		<section className="srv-card" aria-label="Dev servers" data-mode={mode}>
			<div className="srv-card-head">
				<span className={`dot ${MODE_DOT[mode]}`} />
				<b className="srv-card-title">{headline}</b>
				<span className="row-actions">
					{isBroken && (
						<button
							type="button"
							className="btn sm primary"
							disabled={isFixAsked}
							onClick={() => onFix(headline)}
						>
							{isFixAsked ? 'Asked Crew' : 'Ask Crew to fix it'}
						</button>
					)}
					{CARD_ACTIONS[mode].map((each) => (
						<button
							key={each}
							type="button"
							className={`btn sm ${each === 'start' && !isBroken ? 'primary' : ''}`}
							title={each === 'verify' ? 'Tries each server alone, then stops it' : undefined}
							disabled={action.isBusy}
							onClick={() => press(each)}
						>
							{ACTION_LABELS[each]}
						</button>
					))}
				</span>
			</div>
			<div className={`srv-split ${target ? 'open' : ''}`}>
				<div className="srv-list">
					{isProjectList(mode)
						? projectLines.map((runner) => (
								<button
									key={runner.project}
									type="button"
									className={`srv-line ${isOpen({ project: runner.project, server: null }) ? 'sel' : ''}`}
									data-project={runner.project}
									data-state={runner.state}
									onClick={() => open({ project: runner.project, server: null })}
								>
									<span className={`dot ${DOT_BY_STATE[runner.state]}`} />
									<span className="srv-text">
										<b>{runner.project}</b>
										<span className="m">{runner.side}</span>
									</span>
								</button>
							))
						: lines.map((line) => (
								<button
									key={`${line.project} ${line.name}`}
									type="button"
									className={`srv-line ${isOpen({ project: line.project, server: line.name }) ? 'sel' : ''}`}
									data-server={line.name}
									data-state={line.state}
									title={`${line.name} · ${line.project} · ${line.command}`}
									onClick={() => open({ project: line.project, server: line.name })}
								>
									<span className={`dot ${SERVER_DOT[line.state]}`} />
									<span className="srv-text">
										<b>{line.name}</b>
										<span className="m">
											{line.project} · {line.command}
										</span>
									</span>
									<ServerAddress
										url={line.url}
										isLink={line.url !== null && isLink(line.url)}
										chip={describeServerChip(line, isTried || mode === 'verifying')}
									/>
								</button>
							))}
					{!isProjectList(mode) && lines.length === 0 && (
						<div className="srv-line static">
							<span className="dot idle" />
							<span className="srv-text">
								<span className="m">{isReading ? 'Reading…' : 'No dev servers'}</span>
							</span>
						</div>
					)}
				</div>
				{target && (
					<LogPane
						key={`${mode} ${target.project} ${target.server ?? ''}`}
						machine={machine}
						command={logCommandFor({ mode, ref, target, lines: LOG_LINES })}
						title={target.server ? target.server : `${target.project} install`}
						onClose={() => setIsClosed(true)}
					/>
				)}
			</div>
			{isOutOfReach && (
				<p className="srv-reach">
					These addresses open only on {isRemote ? machineTitle : 'the computer crew runs on'}.{' '}
					<button type="button" className="os-link" onClick={onReach}>
						Ask Crew to change that…
					</button>
				</p>
			)}
			<ResultLine reply={action.last && !isOk(action.last) ? action.last : refused} />
		</section>
	);
};
