// A session or a task in the big card: its head (where it is, its workstream's cards), its stream as
// the page draws it, what it waits on at full width, and the message box. It follows the session and
// the shared lists live and reports them, so its actions and what voice reads stay what is shown.
import { isServerFailing } from '../crew/derive.js';
import type { ToolViewProps } from './workspace/define-tool.js';
import { type ReactNode, useCallback, useMemo } from 'react';
import type { ApiSession } from '../../api/schema.js';
import { baseRef } from '../../shared/machine-ref.js';
import type { Action } from '../../shared/protocol.js';
import { AskDock } from '../components/AskDock.js';
import { PlanReturnContext } from '../components/PlanSheet.js';
import { DenialSheet } from '../components/DenialSheet.js';
import { QueuedText } from '../components/QueuedText.js';
import type { Dispatch } from '../types.js';
import { CHECKS_ACTION, useCrewSetup } from './crew/use-crew-setup.js';
import {
	canActivate,
	canHandTask,
	canStartTask,
	isManaged,
	startLabelOf,
	isWorking,
	machineTitle,
} from './look.js';
import { OsComposer } from './OsComposer.js';
import { useOsActions, useOverview, usePane, useSetupInfo } from './os-context.js';
import { countRunningAgents } from './runs.js';
import { SessionStreamView } from './SessionStreamView.js';
import { TurnCaption } from './TurnCaption.js';
import { toOsCall } from './tools/dispatch.js';
import { TOOL } from '../../shared/os-tools.js';
import {
	type SessionPaneData,
	hasServers,
	hasChangelog,
	hasWorkstreamCards,
	titleOf,
	toSessionPaneData,
} from './tools/session-tools.js';
import { useResource } from './use-os.js';
import { ColorButton } from './ColorButton.js';
import { markShown } from './tools/mutations.js';
import { colorStyle } from './session-color.js';
import { useIsDictatingHere } from './use-dictating.js';
import { useTurnGuard } from './use-turn-guard.js';
import { useLiveReport } from './use-live-report.js';

// The sheets the page draws dispatch its Actions: a pane action when there is one (the same request
// voice makes), the API directly for the rest.
const usePaneDispatch = (): Dispatch<Action> => {
	const { act } = useOsActions();
	const { run } = usePane();

	return useCallback(
		(action: Action) => {
			const call = toOsCall(action);

			if (call?.kind === 'pane') {
				run(call.actionId, call.args);
			} else if (call) {
				void act(call.request);
			} else {
				// A sheet the page grew a button on that the tab never learned: say so, never fail silently.
				console.warn('[voice-os] an action with no pane action or API route', action.type);
			}
		},
		[act, run],
	);
};

// The card beside: its button closes it when it is the one open.
const SideButton = ({
	tool,
	actionId,
	children,
}: {
	tool: string;
	actionId: string;
	children: ReactNode;
}) => {
	const { run, side, closeSide } = usePane();
	const isDictating = useIsDictatingHere();
	const isOpen = side === tool;

	return (
		<button
			type="button"
			className="os-pane-btn"
			aria-pressed={isOpen}
			disabled={isDictating && !isOpen}
			title={isDictating && !isOpen ? 'Send or cancel the dictation first' : undefined}
			onClick={() => (isOpen ? closeSide() : run(actionId))}
		>
			{children}
		</button>
	);
};

// The phone's card head is a line shorter: where it runs, not its branch.
const withoutBranch = (sub: string): string =>
	sub
		.split(' · ')
		.filter((part) => !part.startsWith('branch '))
		.join(' · ');

const SessionHead = ({ data }: { data: SessionPaneData }) => {
	const { run, runNow } = usePane();
	const { isSmall } = useOsActions();
	const { session, task, parent, workstream } = data;
	const servers = workstream?.servers ?? [];
	const serversTone = servers.some(isServerFailing) ? 'needs' : servers.length > 0 ? 'good' : 'off';
	const isOpenTask = task !== null && !task.isClosed;
	const setup = useCrewSetup(session);
	const running = countRunningAgents(data);
	const { sessions } = useOverview();
	// A task's card has its workstream's.
	const color = sessions.find((each) => each.ref === baseRef(session.ref))?.color ?? null;
	const agents = (
		<SideButton tool={TOOL.runs} actionId="runs">
			{running > 0 && <span className="dot running" />}
			Agents {running > 0 && <span className="c-dim">{running}</span>}
		</SideButton>
	);

	return (
		<div className={`os-card-head ${color === null ? '' : 'has-color'}`} style={colorStyle(color)}>
			<div className="os-head-text">
				{parent && (
					<button type="button" className="btn ghost sm os-parent" onClick={() => run('parent')}>
						← {parent.label}
					</button>
				)}
				<h2>
					{titleOf(data)} <span className={`dot ${data.tone}`} />
				</h2>
				<p className="os-sub">{isSmall ? withoutBranch(data.sub) : data.sub}</p>
			</div>
			<div className="os-head-actions">
				{task && canStartTask(task) && (
					<button type="button" className="btn" onClick={() => run('start_task')}>
						{startLabelOf(task)}
					</button>
				)}
				{task && canHandTask(task) && (
					<button type="button" className="btn" onClick={() => run('hand_task')}>
						Hand over
					</button>
				)}
				{isOpenTask && (
					<button type="button" className="btn ghost" onClick={() => run('close_task')}>
						Close task
					</button>
				)}
				{isWorking(session) && (
					<button type="button" className="btn ghost os-stop" onClick={() => run('interrupt')}>
						Stop
					</button>
				)}
				{canActivate(session) && (
					<button type="button" className="btn" onClick={() => run('activate')}>
						Activate
					</button>
				)}
				{session.kind === 'setup' && (
					<div className="os-pane-btns">
						{setup && (
							<SideButton tool={TOOL.setupChecks} actionId={CHECKS_ACTION}>
								<span
									className={`dot ${setup.isBusy ? 'running' : setup.isUnsettled ? 'needs' : 'good'}`}
								/>
								Checks
							</SideButton>
						)}
						{agents}
					</div>
				)}
				{hasWorkstreamCards(data) && (
					<div className="os-pane-btns">
						{hasServers(data) && (
							<SideButton tool={TOOL.devServers} actionId="servers">
								<span className={`dot ${serversTone}`} />
								Dev servers
							</SideButton>
						)}
						{task && (
							<SideButton tool={TOOL.taskDetails} actionId="task_details">
								Details
							</SideButton>
						)}
						<SideButton tool={TOOL.workstreamTasks} actionId="tasks">
							Tasks <span className="c-dim">{data.openTasks.length}</span>
						</SideButton>
						{hasChangelog(data) && (
							<SideButton tool={TOOL.changelog} actionId="changelog">
								Changelog
							</SideButton>
						)}
						<SideButton tool={TOOL.tools} actionId="tools">
							Tools
						</SideButton>
						{agents}
						{isManaged(session) && (
							<ColorButton
								color={color}
								// Left by a click on another session, the color goes ahead of it.
								onPick={(next) =>
									runNow('color', { color: next ?? '', shown: markShown(session.ref) })
								}
							/>
						)}
					</div>
				)}
			</div>
		</div>
	);
};

// Its Claude stopped by itself: why, and the way back. The words waiting for it go with its start.
const CrashLine = ({ crash }: { crash: string }) => {
	const { run } = usePane();
	const guard = useTurnGuard();

	return (
		<div className="os-crash" role="alert">
			<span className="dot os-crash-dot" />
			<span className="os-grow">
				<b>Claude stopped</b>
				<small>{crash.replace(/\.$/, '')} · nothing you said was lost</small>
			</span>
			<button
				type="button"
				className="btn sm"
				disabled={guard.isHeld('restart')}
				onClick={() => guard.hold('restart', () => run('restart'))}
			>
				Restart
			</button>
		</div>
	);
};

const Dock = ({ session, dispatch }: { session: ApiSession; dispatch: Dispatch<Action> }) => {
	const [ask, ...moreAsks] = session.asks;
	const [denial] = session.denials;

	return (
		<>
			{ask && (
				<PlanReturnContext.Provider value={session.afterPlan}>
					<AskDock ask={ask} label={session.label} dispatch={dispatch} />
				</PlanReturnContext.Provider>
			)}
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

export const SessionCard = ({
	data: loaded,
	fields,
	report,
}: ToolViewProps<SessionPaneData, { ref: string }>) => {
	const overview = useOverview();
	const entry = useResource({ kind: 'session', ref: fields.ref });
	const dispatch = usePaneDispatch();
	const setup = useSetupInfo();
	const fresh = useMemo(
		() =>
			entry?.data && overview.isLoaded && !overview.error
				? {
						...toSessionPaneData(entry.data, overview),
						...(entry.data.kind === 'setup' ? { isAlone: setup.isOn, setupNext: setup.next } : {}),
					}
				: null,
		[entry?.data, overview, setup],
	);
	const data = fresh ?? loaded;

	useLiveReport(fresh, report);

	const title = titleOf(data);

	return (
		<section className="os-card os-main os-screen os-session" aria-label={title}>
			<SessionHead data={data} />
			{data.isOffline && (
				<div className="os-offline" role="status">
					{machineTitle(overview.machines, data.session.machine)} is offline. Words you send wait in
					its queue until it is back.
				</div>
			)}
			{data.crash !== null && <CrashLine crash={data.crash} />}
			<SessionStreamView session={data.session} task={data.task} />
			<div className="os-dock">
				<Dock session={data.session} dispatch={dispatch} />
				<TurnCaption />
				<OsComposer session={data.session} title={title} dispatch={dispatch} />
			</div>
		</section>
	);
};
