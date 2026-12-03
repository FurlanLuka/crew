// A session or a task in the big card: its head (where it is, its workstream's cards), its stream as
// the page draws it, what it waits on at full width, and the message box. It follows the session and
// the shared lists live and reports them, so its actions and what voice reads stay what is shown.
import type { ToolViewProps } from '@furlanluka/gen-ui-react/define-tool';
import { type ReactNode, useCallback, useEffect, useMemo } from 'react';
import type { ApiSession } from '../../api/schema.js';
import type { Action } from '../../shared/protocol.js';
import { AskDock } from '../components/AskDock.js';
import { DenialSheet } from '../components/DenialSheet.js';
import { SayHintsContext } from '../components/PromptSheet.js';
import { QueuedText } from '../components/QueueList.js';
import type { Dispatch } from '../types.js';
import { toApiRequest, toPendingAsk } from './adapt.js';
import { isServerFailing, machineTitle } from './look.js';
import { OsComposer } from './OsComposer.js';
import { useOsActions, useOverview, usePane } from './os-context.js';
import { SessionStreamView } from './SessionStreamView.js';
import { TurnCaption } from './TurnCaption.js';
import { toRunCall } from './tools/dispatch.js';
import { TOOL } from '../../shared/genui-tools.js';
import {
	type SessionPaneData,
	hasServers,
	hasWorkstreamCards,
	titleOf,
	toSessionPaneData,
} from './tools/session-tools.js';
import { useResource } from './use-os.js';

// The sheets the page draws dispatch its Actions: a pane action when there is one (the same request
// voice makes), the API directly for the rest.
const usePaneDispatch = (): Dispatch => {
	const { act } = useOsActions();
	const { run } = usePane();

	return useCallback(
		(action: Action) => {
			const call = toRunCall(action);

			if (call) {
				run(call.actionId, call.args);

				return;
			}

			const request = toApiRequest(action);

			if (request) {
				void act(request);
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
	const isOpen = side === tool;

	return (
		<button
			type="button"
			className="os-pane-btn"
			aria-pressed={isOpen}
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
	const { run } = usePane();
	const { isPhone } = useOsActions();
	const { session, task, parent, workstream } = data;
	const servers = workstream?.servers ?? [];
	const serversTone = servers.some(isServerFailing) ? 'needs' : servers.length > 0 ? 'good' : 'off';
	const isWorking = session.status === 'running' || session.status === 'blocked';
	const isOpenTask = task !== null && !task.isClosed;

	return (
		<div className="os-card-head">
			<div className="os-head-text">
				{parent && (
					<button type="button" className="btn ghost sm os-parent" onClick={() => run('parent')}>
						← {parent.label}
					</button>
				)}
				<h2>
					{titleOf(data)} <span className={`dot ${data.tone}`} />
				</h2>
				<p className="os-sub">{isPhone ? withoutBranch(data.sub) : data.sub}</p>
			</div>
			<div className="os-head-actions">
				{isOpenTask && task.status === 'not_started' && !task.isRunning && (
					<button type="button" className="btn" onClick={() => run('start_task')}>
						Start
					</button>
				)}
				{isOpenTask && (
					<>
						<button type="button" className="btn" onClick={() => run('hand_task')}>
							Hand over
						</button>
						<button type="button" className="btn ghost" onClick={() => run('close_task')}>
							Close task
						</button>
					</>
				)}
				{isWorking && (
					<button type="button" className="btn ghost os-stop" onClick={() => run('interrupt')}>
						Stop
					</button>
				)}
				{!session.isActive && (session.kind === 'main' || session.kind === 'chat') && (
					<button type="button" className="btn" onClick={() => run('activate')}>
						Activate
					</button>
				)}
				{hasWorkstreamCards(data) && (
					<div className="os-pane-btns">
						{hasServers(data) && (
							<SideButton tool={TOOL.devServers} actionId="servers">
								<span className={`dot ${serversTone}`} />
								Dev servers
							</SideButton>
						)}
						<SideButton tool={TOOL.workstreamTasks} actionId="tasks">
							Tasks <span className="c-dim">{data.openTasks}</span>
						</SideButton>
						<SideButton tool={TOOL.tools} actionId="tools">
							Tools
						</SideButton>
					</div>
				)}
			</div>
		</div>
	);
};

const Dock = ({ session, dispatch }: { session: ApiSession; dispatch: Dispatch }) => {
	const [ask, ...moreAsks] = session.asks;
	const [denial] = session.denials;

	return (
		<>
			{ask && (
				<SayHintsContext.Provider value>
					<AskDock ask={toPendingAsk(ask)} label={session.label} dispatch={dispatch} />
				</SayHintsContext.Provider>
			)}
			{moreAsks.length > 0 && (
				<div className="os-more-asks c-dim">{moreAsks.length} more waiting after this one</div>
			)}
			{!ask && denial && (
				<SayHintsContext.Provider value>
					<DenialSheet denial={{ ...denial }} label={session.label} dispatch={dispatch} />
				</SayHintsContext.Provider>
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
	// Only what it follows live is reported: a report becomes the pane's data, so one built from that
	// data would report itself again.
	const fresh = useMemo(
		() =>
			entry?.data && overview.isLoaded && !overview.error
				? toSessionPaneData(entry.data, overview)
				: null,
		[entry?.data, overview],
	);
	const data = fresh ?? loaded;

	useEffect(() => {
		if (fresh) {
			report(fresh);
		}
	}, [fresh, report]);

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
			<SessionStreamView session={data.session} />
			<div className="os-dock">
				<Dock session={data.session} dispatch={dispatch} />
				<TurnCaption />
				<OsComposer session={data.session} title={title} dispatch={dispatch} />
			</div>
		</section>
	);
};
