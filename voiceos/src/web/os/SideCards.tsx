// The cards beside the big one: the workstream's dev servers and their logs, its tasks, the saved
// tools, what needs you, and what ran beside the session (sub-agents, other sessions' asks). On a
// phone each is a bottom card, and logs take the whole screen.
import { type ReactNode, useEffect, useState } from 'react';
import type { ApiDevServer, ApiSessionRuns } from '../../api/schema.js';
import { baseRef } from '../../shared/machine-ref.js';
import { StreamLine } from '../components/StreamLine.js';
import { listNeeds, stateOfTask, toneOfTask } from './derive.js';
import type { Screen, Side } from './nav.js';
import { useOsActions, useOverview } from './os-context.js';
import { useOsClient, useResource } from './use-os.js';

const FOLLOW_MS = 2_000;
// The same reading the page's logs use: a line that says it failed is red.
const FAILED_LINE = /error|exception|failed|fatal|exited with code [1-9]/i;

const part = (value: string): string => encodeURIComponent(value);

const isFailed = (server: ApiDevServer): boolean =>
	server.state === 'died' || server.state === 'not listening';

interface SideFrameProps {
	label: string;
	title: ReactNode;
	sub: string;
	back?: { label: string; go: () => void };
	isWide?: boolean;
	children: ReactNode;
	foot?: ReactNode;
}

const SideFrame = ({ label, title, sub, back, isWide = false, children, foot }: SideFrameProps) => {
	const { setSide, isPhone } = useOsActions();
	const isFull = isPhone && isWide;
	const card = (
		<aside
			className={`os-side ${isWide ? 'wide' : ''} ${isFull ? 'full' : ''}`}
			aria-label={label}
			{...(isPhone ? { role: 'dialog' } : {})}
		>
			{isPhone && !isFull && <span className="os-grabber" aria-hidden="true" />}
			<div className="os-card-head">
				<div className="os-head-text">
					{back && (
						<button type="button" className="btn ghost sm os-parent" onClick={back.go}>
							← {back.label}
						</button>
					)}
					<h3>{title}</h3>
					<p className="os-sub">{sub}</p>
				</div>
				<button
					type="button"
					className="btn ghost sm"
					aria-label={`Close ${label}`}
					onClick={() => setSide(null)}
				>
					✕
				</button>
			</div>
			<div className="os-side-body">{children}</div>
			{foot && <div className="os-side-foot">{foot}</div>}
		</aside>
	);

	if (!isPhone || isFull) {
		return card;
	}

	return (
		<div className="os-sheet-wrap">
			<button
				type="button"
				className="os-scrim"
				aria-label={`Close ${label}`}
				onClick={() => setSide(null)}
			/>
			{card}
		</div>
	);
};

const ServersCard = ({ workstream, label }: { workstream: string; label: string }) => {
	const entry = useResource({ kind: 'servers', workstream });
	const { act, setSide } = useOsActions();
	const servers = entry?.data?.servers ?? [];
	const isStarting = entry?.data?.isStarting ?? false;
	const path = `/workstreams/${part(workstream)}/servers`;

	return (
		<SideFrame
			label="Dev servers"
			title="Dev servers"
			sub={`${label} · run them here, configure them in Set up`}
		>
			{entry?.status === 'error' && <div className="os-item c-crit">{entry.message}</div>}
			{!entry?.data && entry?.status !== 'error' && <div className="os-item c-dim">Loading…</div>}
			{entry?.data && servers.length === 0 && (
				<div className="os-item">
					<span className="c-dim">{isStarting ? 'Starting…' : 'Not running.'}</span>
					<div className="os-btns">
						<button
							type="button"
							className="btn sm primary"
							disabled={isStarting}
							onClick={() =>
								void act(
									{ method: 'POST', path: `${path}/start` },
									`Starting ${label}'s dev servers`,
								)
							}
						>
							Start
						</button>
					</div>
				</div>
			)}
			{servers.map((server) => (
				<div
					key={server.name}
					className={`os-item ${isFailed(server) ? 'bad' : ''}`}
					data-server={server.name}
				>
					<div className="os-row">
						<span
							className={`dot ${isFailed(server) ? 'needs' : server.state === 'starting' ? 'running' : 'good'}`}
						/>
						<b className="os-grow">{server.name}</b>
						{isFailed(server) && <span className="c-crit">{server.state}</span>}
						<button
							type="button"
							className="os-icon-btn sm"
							aria-label={`${server.name} logs`}
							title="Logs"
							onClick={() => setSide({ kind: 'logs', server: server.name })}
						>
							<svg viewBox="0 0 16 16" aria-hidden="true">
								<path d="M3 4h10M3 8h10M3 12h6" />
							</svg>
						</button>
						{server.url && (
							<a
								className="os-icon-btn sm"
								href={server.url}
								target="_blank"
								rel="noopener noreferrer"
								title={`Open ${server.name} (${server.url})`}
							>
								<span className="sr-only">Open {server.name}</span>
								<svg viewBox="0 0 16 16" aria-hidden="true">
									<path d="M9 3h4v4M13 3L7.5 8.5M11 9.5V13H3V5h3.5" />
								</svg>
							</a>
						)}
					</div>
					<small className={`os-mono ${isFailed(server) ? 'c-crit' : 'c-dim'}`}>
						{server.detail ?? (server.port ? `port ${server.port}` : 'no port')}
					</small>
				</div>
			))}
			{servers.filter(isFailed).map((server) => (
				<div key={`fix-${server.name}`} className="os-item offer">
					<span>
						{server.name} {server.state}
						{server.detail ? `: ${server.detail}` : ''}. Ask {label} to fix it?
					</span>
					<div className="os-btns">
						<button
							type="button"
							className="btn sm danger"
							onClick={() =>
								void act(
									{ method: 'POST', path: `${path}/${part(server.name)}/fix` },
									`Asked ${label} to fix ${server.name}`,
								)
							}
						>
							Fix {server.name}
						</button>
					</div>
				</div>
			))}
			{servers.length > 0 && (
				<div className="os-btns">
					<button
						type="button"
						className="btn sm"
						disabled={isStarting}
						onClick={() =>
							void act(
								{ method: 'POST', path: `${path}/restart` },
								`Restarting ${label}'s dev servers`,
							)
						}
					>
						Restart
					</button>
					<button
						type="button"
						className="btn sm ghost"
						onClick={() =>
							void act({ method: 'POST', path: `${path}/stop` }, `Stopped ${label}'s dev servers`)
						}
					>
						Stop
					</button>
				</div>
			)}
		</SideFrame>
	);
};

const LogsCard = ({
	workstream,
	label,
	server,
}: {
	workstream: string;
	label: string;
	server: string;
}) => {
	const client = useOsClient();
	const { act, setSide } = useOsActions();
	const servers = useResource({ kind: 'servers', workstream });
	const key = { kind: 'logs', workstream, server } as const;
	const entry = useResource(key);
	const [isFollowing, setIsFollowing] = useState(true);
	const [isCopied, setIsCopied] = useState(false);
	const listed = servers?.data?.servers ?? [];
	const shown = listed.find((each) => each.name === server);
	const lines = entry?.data?.lines ?? [];

	// A log grows without an event: while followed it is read again every few seconds.
	useEffect(() => {
		if (!isFollowing) {
			return;
		}

		const timer = setInterval(() => client.refetch(key), FOLLOW_MS);

		return () => clearInterval(timer);
	}, [client, workstream, server, isFollowing]);

	const copy = async () => {
		try {
			await navigator.clipboard.writeText(lines.join('\n'));
			setIsCopied(true);
			setTimeout(() => setIsCopied(false), 1_500);
		} catch {
			// No clipboard here (an insecure origin): nothing to say beyond the button staying as it is.
		}
	};

	return (
		<SideFrame
			label={`${server} logs`}
			isWide
			back={{ label: 'Dev servers', go: () => setSide({ kind: 'servers' }) }}
			title={
				<>
					{server}{' '}
					<span className={shown && isFailed(shown) ? 'c-crit' : 'c-good'}>
						· {shown?.state ?? 'stopped'}
					</span>
				</>
			}
			sub={`${label} · ${shown?.url ?? 'no port'} · ${isFollowing ? 'following, new lines as they come' : 'paused'}`}
			foot={
				<>
					<button
						type="button"
						className="btn sm ghost"
						onClick={() => setIsFollowing((on) => !on)}
					>
						{isFollowing ? 'Pause' : 'Follow'}
					</button>
					<button type="button" className="btn sm ghost" onClick={() => void copy()}>
						{isCopied ? 'Copied' : 'Copy'}
					</button>
					<span className="os-grow" />
					<button
						type="button"
						className="btn sm"
						onClick={() =>
							void act(
								{ method: 'POST', path: `/workstreams/${part(workstream)}/servers/restart` },
								`Restarting ${label}'s dev servers`,
							)
						}
					>
						Restart dev servers
					</button>
				</>
			}
		>
			{listed.length > 1 && (
				<div className="os-tabs" role="tablist" aria-label="Server">
					{listed.map((each) => (
						<button
							key={each.name}
							type="button"
							role="tab"
							className="os-tab"
							aria-selected={each.name === server}
							onClick={() => setSide({ kind: 'logs', server: each.name })}
						>
							<span className={`dot ${isFailed(each) ? 'needs' : 'good'}`} />
							{each.name}
						</button>
					))}
				</div>
			)}
			<div className="os-logs os-mono" role="log" aria-label="log lines">
				{entry?.status === 'error' && <div className="c-crit">{entry.message}</div>}
				{!entry?.data && entry?.status !== 'error' && <div className="c-dim">Loading…</div>}
				{entry?.data && lines.length === 0 && <div className="c-dim">Nothing logged yet.</div>}
				{lines.map((line, index) => (
					<div key={index} className={FAILED_LINE.test(line) ? 'c-crit' : ''}>
						{line || ' '}
					</div>
				))}
			</div>
		</SideFrame>
	);
};

const TasksCard = ({ workstream, label }: { workstream: string; label: string }) => {
	const overview = useOverview();
	const { open, act } = useOsActions();
	const [title, setTitle] = useState<string | null>(null);
	const tasks = overview.tasks.filter((task) => task.workstream === workstream && !task.isClosed);

	const create = async () => {
		const words = title?.trim();

		if (!words) {
			return;
		}

		const result = await act(
			{ method: 'POST', path: '/tasks', body: { workstream, title: words } },
			'Task added',
		);

		if (result.ok) {
			setTitle(null);
		}
	};

	return (
		<SideFrame label="Tasks" title="Tasks" sub={`${label} · opening one takes the big card`}>
			{tasks.length === 0 && <div className="os-item c-dim">No open tasks.</div>}
			{tasks.map((task) => (
				<button
					key={task.ref}
					type="button"
					className="os-row-btn"
					onClick={() => open({ kind: 'session', ref: task.ref })}
				>
					<span className={`dot ${toneOfTask(task)}`} />
					<span className="os-row-text">
						<b>{task.title}</b>
						<small className="os-mono">#{task.n}</small>
					</span>
					<span className={`os-row-state tone-${toneOfTask(task)}`}>{stateOfTask(task)}</span>
				</button>
			))}
			{title === null ? (
				<div className="os-btns">
					<button type="button" className="btn sm ghost" onClick={() => setTitle('')}>
						New task
					</button>
				</div>
			) : (
				<form
					className="os-item"
					onSubmit={(event) => {
						event.preventDefault();
						void create();
					}}
				>
					<label className="os-field">
						<span className="os-lbl">What should it do?</span>
						<input
							// biome-ignore lint/a11y/noAutofocus: the form opens on request; typing is next.
							autoFocus
							value={title}
							maxLength={200}
							onChange={(event) => setTitle(event.target.value)}
						/>
					</label>
					<div className="os-btns">
						<button type="submit" className="btn sm primary" disabled={!title.trim()}>
							Add task
						</button>
						<button type="button" className="btn sm ghost" onClick={() => setTitle(null)}>
							Cancel
						</button>
					</div>
				</form>
			)}
		</SideFrame>
	);
};

const ToolsCard = ({ workstream }: { workstream: string }) => {
	const entry = useResource({ kind: 'tools' });
	const { act } = useOsActions();
	const tools = entry?.data?.tools ?? [];

	return (
		<SideFrame label="Tools" title="Tools" sub="Each run starts as its own task">
			{entry?.data && tools.length === 0 && (
				<div className="os-item c-dim">No saved tools. Save one with crew tool add.</div>
			)}
			{tools.map((tool) => (
				<div key={tool.id} className="os-item">
					<div className="os-row">
						<b className="os-grow">{tool.name}</b>
						<button
							type="button"
							className="btn sm"
							onClick={() =>
								void act(
									{ method: 'POST', path: `/tools/${part(tool.id)}/run`, body: { workstream } },
									`${tool.name} started as a task`,
								)
							}
						>
							Run
						</button>
					</div>
					<small className="c-dim os-clip">{tool.prompt}</small>
				</div>
			))}
		</SideFrame>
	);
};

const NeedsCard = () => {
	const overview = useOverview();
	const { open } = useOsActions();
	const needs = listNeeds(overview);

	return (
		<SideFrame label="Needs you" title="Needs you" sub="Oldest first · open one to answer it">
			{needs.length === 0 && <div className="os-item c-dim">Nothing needs you right now.</div>}
			{needs.map((row) => (
				<button
					key={row.id}
					type="button"
					className="os-row-btn"
					onClick={() => open(row.screen, row.side)}
				>
					<span className="dot needs" />
					<span className="os-row-text">
						<b>{row.title}</b>
						<small className="os-mono">{row.sub}</small>
					</span>
					<span className="c-dim">›</span>
				</button>
			))}
		</SideFrame>
	);
};

type Run =
	| {
			kind: 'subagent';
			id: string;
			title: string;
			sub: string;
			isRunning: boolean;
			items: ApiSessionRuns['subagents'][number]['items'];
			answer: null;
	  }
	| {
			kind: 'peer';
			id: string;
			title: string;
			sub: string;
			isRunning: boolean;
			items: ApiSessionRuns['peers'][number]['items'];
			answer: string | null;
	  };

const listRuns = (runs: ApiSessionRuns | null): Run[] => [
	...(runs?.subagents ?? []).map(
		(run): Run => ({
			kind: 'subagent',
			id: run.taskId,
			title: run.description,
			sub: `${run.agentType ?? 'sub-agent'} · ${run.isRunning ? 'running' : 'done'}`,
			isRunning: run.isRunning,
			items: run.items,
			answer: null,
		}),
	),
	...(runs?.peers ?? []).map(
		(run): Run => ({
			kind: 'peer',
			id: run.requestId,
			title: run.text,
			sub: `${run.kind === 'secret' ? 'secret for' : 'asked by'} ${run.fromLabel} · ${run.status}`,
			isRunning: run.settledAt === null,
			items: run.items,
			answer: run.answer,
		}),
	),
];

const RunsCard = ({ sessionRef, id }: { sessionRef: string; id: string | null }) => {
	const entry = useResource({ kind: 'runs', ref: sessionRef });
	const { setSide } = useOsActions();
	const runs = listRuns(entry?.data ?? null);
	const open = id ? runs.find((run) => run.id === id) : undefined;

	if (open) {
		return (
			<SideFrame
				label="Transcript"
				isWide
				back={{ label: 'Sub-agents', go: () => setSide({ kind: 'runs', id: null }) }}
				title={
					<>
						{open.title} <span className={`dot ${open.isRunning ? 'running' : 'good'}`} />
					</>
				}
				sub={open.sub}
			>
				<div className="vo-stream os-run-stream">
					{open.items.length === 0 && <div className="c-dim">No steps yet.</div>}
					{open.items.map((item) => (
						<StreamLine key={item.id} item={item} />
					))}
					{open.answer && <div className="line text">{open.answer}</div>}
				</div>
			</SideFrame>
		);
	}

	return (
		<SideFrame
			label="Sub-agents"
			title="Sub-agents and asks"
			sub="What ran beside this session · open one for its steps"
		>
			{runs.length === 0 && <div className="os-item c-dim">Nothing ran beside it yet.</div>}
			{runs.map((run) => (
				<button
					key={run.id}
					type="button"
					className="os-row-btn"
					onClick={() => setSide({ kind: 'runs', id: run.id })}
				>
					<span className={`dot ${run.isRunning ? 'running' : 'good'}`} />
					<span className="os-row-text">
						<b>{run.title}</b>
						<small className="os-mono">{run.sub}</small>
					</span>
					<span className="c-dim">›</span>
				</button>
			))}
		</SideFrame>
	);
};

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
			return <RunsCard sessionRef={screen.ref} id={side.id} />;
	}
};
