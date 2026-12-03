// A session or a task in the big card: its head (where it is, its workstream's cards), its stream as
// the page draws it, what it waits on at full width, and the message box.
import { useCallback } from 'react';
import type { ApiSession, ApiTask } from '../../api/schema.js';
import { baseRef, isTaskRef } from '../../shared/machine-ref.js';
import type { Action } from '../../shared/protocol.js';
import { AskDock } from '../components/AskDock.js';
import { DenialSheet } from '../components/DenialSheet.js';
import { QueuedText } from '../components/QueueList.js';
import type { Dispatch } from '../types.js';
import { toApiRequest, toPendingAsk } from './adapt.js';
import {
	describeSessionSub,
	isOffline,
	lookOfSession,
	machineTitle,
	stateOfTask,
	toneOfTask,
} from './derive.js';
import { OsComposer } from './OsComposer.js';
import { useOsActions, useOverview } from './os-context.js';
import { SessionStreamView } from './SessionStreamView.js';
import { useResource } from './use-os.js';

const part = (value: string): string => encodeURIComponent(value);

// The sheets the page draws dispatch its Actions; here each becomes its API request.
const useApiDispatch = (): Dispatch => {
	const { act } = useOsActions();

	return useCallback(
		(action: Action) => {
			const request = toApiRequest(action);

			if (request) {
				void act(request);
			}
		},
		[act],
	);
};

interface HeadProps {
	session: ApiSession;
	task: ApiTask | undefined;
	runCount: number;
}

const SessionHead = ({ session, task, runCount }: HeadProps) => {
	const overview = useOverview();
	const { open, toggleSide, act, side } = useOsActions();
	const ref = session.ref;
	const pressed = side?.kind === 'logs' ? 'servers' : side?.kind;
	const look = lookOfSession({
		session,
		asks: overview.asks,
		denials: session.denials.length,
		isOffline: isOffline(overview.machines, session.machine),
	});
	const tone = task && look.tone !== 'needs' ? toneOfTask(task) : look.tone;
	const parent = isTaskRef(ref) ? baseRef(ref) : null;
	const parentLabel = parent
		? (overview.sessions.find((each) => each.ref === parent)?.label ?? parent)
		: null;
	const workstream = overview.workstreams.find((each) => each.ref === baseRef(ref));
	const servers = workstream?.servers ?? [];
	const serversTone = servers.some(
		(server) => server.state === 'died' || server.state === 'not listening',
	)
		? 'needs'
		: servers.length > 0
			? 'good'
			: 'off';
	const openTasks = overview.tasks.filter(
		(each) => each.workstream === baseRef(ref) && !each.isClosed,
	).length;
	const isWorking = session.status === 'running' || session.status === 'blocked';
	const hasWorkstreamCards =
		session.kind === 'main' || session.kind === 'chat' || session.kind === 'task';

	return (
		<div className="os-card-head">
			<div className="os-head-text">
				{parent && (
					<button
						type="button"
						className="btn ghost sm os-parent"
						onClick={() => open({ kind: 'session', ref: parent })}
					>
						← {parentLabel}
					</button>
				)}
				<h2>
					{task?.title ?? session.label} <span className={`dot ${tone}`} />
				</h2>
				<p className="os-sub">
					{describeSessionSub(session, overview.machines)}
					{task ? ` · ${stateOfTask(task)}` : ''}
				</p>
			</div>
			<div className="os-head-actions">
				{task && !task.isClosed && task.status === 'not_started' && !task.isRunning && (
					<button
						type="button"
						className="btn"
						onClick={() =>
							void act({ method: 'POST', path: `/tasks/${part(ref)}/start` }, 'Started')
						}
					>
						Start
					</button>
				)}
				{task && !task.isClosed && (
					<>
						<button
							type="button"
							className="btn"
							onClick={() =>
								void act(
									{ method: 'POST', path: `/tasks/${part(ref)}/hand` },
									'Handed over to the main session',
								)
							}
						>
							Hand over
						</button>
						<button
							type="button"
							className="btn ghost"
							onClick={async () => {
								const result = await act(
									{ method: 'POST', path: `/tasks/${part(ref)}/close` },
									'Closed',
								);

								if (result.ok && parent) {
									open({ kind: 'session', ref: parent });
								}
							}}
						>
							Close task
						</button>
					</>
				)}
				{isWorking && (
					<button
						type="button"
						className="btn ghost os-stop"
						onClick={() => void act({ method: 'POST', path: `/sessions/${part(ref)}/interrupt` })}
					>
						Stop
					</button>
				)}
				{!session.isActive && (session.kind === 'main' || session.kind === 'chat') && (
					<button
						type="button"
						className="btn"
						onClick={() => void act({ method: 'POST', path: `/sessions/${part(ref)}/activate` })}
					>
						Activate
					</button>
				)}
				{hasWorkstreamCards && (
					<div className="os-pane-btns">
						{session.kind !== 'chat' && !workstream?.isChat && (
							<button
								type="button"
								className="os-pane-btn"
								aria-pressed={pressed === 'servers'}
								onClick={() => toggleSide({ kind: 'servers' })}
							>
								<span className={`dot ${serversTone}`} />
								Dev servers
							</button>
						)}
						<button
							type="button"
							className="os-pane-btn"
							aria-pressed={pressed === 'tasks'}
							onClick={() => toggleSide({ kind: 'tasks' })}
						>
							Tasks <span className="c-dim">{openTasks}</span>
						</button>
						<button
							type="button"
							className="os-pane-btn"
							aria-pressed={pressed === 'tools'}
							onClick={() => toggleSide({ kind: 'tools' })}
						>
							Tools
						</button>
						{runCount > 0 && (
							<button
								type="button"
								className="os-pane-btn"
								aria-pressed={pressed === 'runs'}
								onClick={() => toggleSide({ kind: 'runs', id: null })}
							>
								Sub-agents <span className="c-dim">{runCount}</span>
							</button>
						)}
					</div>
				)}
			</div>
		</div>
	);
};

const Dock = ({ session }: { session: ApiSession }) => {
	const dispatch = useApiDispatch();
	const [ask, ...moreAsks] = session.asks;
	const [denial] = session.denials;

	return (
		<>
			{ask && <AskDock ask={toPendingAsk(ask)} label={session.label} dispatch={dispatch} />}
			{moreAsks.length > 0 && (
				<div className="os-more-asks c-dim">{moreAsks.length} more waiting after this one</div>
			)}
			{!ask && denial && (
				<DenialSheet denial={{ ...denial }} label={session.label} dispatch={dispatch} />
			)}
			{session.queue.map((queued) => (
				<section key={queued.id} className="os-queued" aria-label="queued">
					<span className="c-dim">queued</span>
					<span className="os-queued-text">
						<QueuedText item={{ ...queued }} />
					</span>
					<button
						type="button"
						className="btn sm"
						onClick={() =>
							dispatch({ type: 'promote_queued', ref: session.ref, queuedId: queued.id })
						}
					>
						Send now
					</button>
					<button
						type="button"
						className="btn sm ghost"
						onClick={() =>
							dispatch({ type: 'cancel_queued', ref: session.ref, queuedId: queued.id })
						}
					>
						Take back
					</button>
				</section>
			))}
		</>
	);
};

export const SessionCard = ({ sessionRef }: { sessionRef: string }) => {
	const overview = useOverview();
	const entry = useResource({ kind: 'session', ref: sessionRef });
	const runs = useResource({ kind: 'runs', ref: sessionRef });
	const dispatch = useApiDispatch();
	const session = entry?.data ?? null;
	const task = overview.tasks.find((each) => each.ref === sessionRef);
	const runCount = (runs?.data?.subagents.length ?? 0) + (runs?.data?.peers.length ?? 0);

	if (!session) {
		const isGone = entry?.status === 'error' && entry.code === 'SESSION_NOT_FOUND';

		return (
			<section className="os-card os-main" aria-label={sessionRef} aria-busy={!isGone}>
				<div className="os-empty">
					{isGone
						? `${sessionRef} is gone: its workstream was removed or the task was closed.`
						: entry?.status === 'error'
							? entry.message
							: 'Loading…'}
				</div>
			</section>
		);
	}

	const offline = isOffline(overview.machines, session.machine);

	return (
		<section
			className="os-card os-main os-screen os-session"
			aria-label={task?.title ?? session.label}
		>
			<SessionHead session={session} task={task} runCount={runCount} />
			{offline && (
				<div className="os-offline" role="status">
					{machineTitle(overview.machines, session.machine)} is offline. Words you send wait in its
					queue until it is back.
				</div>
			)}
			<SessionStreamView session={session} runs={runs?.data ?? null} />
			<div className="os-dock">
				<Dock session={session} />
				<OsComposer session={session} title={task?.title ?? session.label} dispatch={dispatch} />
			</div>
		</section>
	);
};
