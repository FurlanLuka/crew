// A workstream on screen: the session column (its header, the state row, the stream) and the
// workstream's sidebar. The column is the main session or one of its tasks; a task's column and the
// sidebar take a cool tint, so a task never reads as the main session. On a desktop only the stream
// scrolls; the header, the sidebar and the voice bar stay put.
import { useState } from 'react';
import { isActive } from '../../shared/active.js';
import { baseRef, isTaskRef, readMachine, toLocalRef } from '../../shared/machine-ref.js';
import { readSessionLabel } from '../../shared/machines.js';
import type { Session, State } from '../../shared/protocol.js';
import { describeSessionBadge, describeSessionMeta, readRefTitle } from '../derive.js';
import { isOk, readCrewLine, runCrew } from '../setup/api.js';
import type { Dispatch } from '../types.js';
import { useNow } from '../use-now.js';
import { describeTaskMeta, readTask, TASK_DOT } from '../workstream.js';
import { RenameSession } from './RenameSession.js';
import { SessionStateRow } from './SessionStateRow.js';
import { SessionStream } from './SessionStream.js';
import { useSessionDialogs } from './use-session-dialogs.js';
import { NewTaskSheet } from './workstream/NewTaskSheet.js';
import { SessionExtras } from './workstream/SessionExtras.js';
import { TaskStatusBlock } from './workstream/TaskStatusBlock.js';
import { WorkstreamSidebar } from './workstream/WorkstreamSidebar.js';

interface CockpitProps {
	session: Session;
	state: State;
	dispatch: Dispatch;
}

// Where a Remove stands: the confirm shown, crew running, or crew's reason it was not removed.
export type Removal =
	| { kind: 'asking' }
	| { kind: 'removing' }
	| { kind: 'failed'; line: string }
	| null;

interface RemoveChatProps {
	session: Session;
	dispatch: Dispatch;
	state: Removal;
	onState: (state: Removal) => void;
}

// A plain session goes: its Claude stops, crew drops its record; the folder and the conversation's
// files stay where they are.
export const RemoveChat = ({ session, dispatch, state, onState }: RemoveChatProps) => {
	const remove = async () => {
		onState({ kind: 'removing' });
		dispatch({ type: 'deactivate', ref: session.ref });
		const reply = await runCrew(readMachine(session.ref), {
			type: 'chat_rm',
			id: toLocalRef(session.ref),
		});

		if (!isOk(reply)) {
			onState({ kind: 'failed', line: readCrewLine(reply) || 'Not removed.' });

			return;
		}

		// Its name and mode go with it, and so does the page: back to Active, before the next listing
		// drops it.
		dispatch({ type: 'rename_session', ref: session.ref, name: '' });
		dispatch({ type: 'set_mode', ref: session.ref, mode: 'auto', by: 'page' });
		dispatch({ type: 'switch_view', view: { kind: 'active' } });
		onState(null);
	};

	if (state?.kind === 'asking') {
		return (
			<>
				<button type="button" className="btn sm danger" onClick={() => void remove()}>
					Remove: its folder stays
				</button>
				<button type="button" className="btn sm ghost" onClick={() => onState(null)}>
					Keep it
				</button>
			</>
		);
	}

	return (
		<>
			<button
				type="button"
				className="btn sm ghost danger"
				disabled={state?.kind === 'removing'}
				onClick={() => onState({ kind: 'asking' })}
			>
				Remove
			</button>
			{state?.kind === 'failed' && <span className="m">{state.line}</span>}
		</>
	);
};

// A session that has not started: why its stream is only history.
export const StoppedNote = ({ session, isOn }: { session: Session; isOn: boolean }) =>
	session.status === 'stopped' && !session.error ? (
		<div className="line notice c-dim">
			{isOn
				? 'Not running yet.'
				: 'Not active: its history only. Voice OS runs no Claude here and says nothing about it.'}
		</div>
	) : null;

interface HeadProps {
	session: Session;
	state: State;
	dispatch: Dispatch;
	now: number;
}

// The main session's header: its name, where and how it is, and what the developer does to it.
const MainHead = ({ session, state, dispatch, now }: HeadProps) => {
	const [isRenaming, setIsRenaming] = useState(false);
	const [removal, setRemoval] = useState<Removal>(null);
	const isOn = isActive(state, session.ref);
	const badge = describeSessionBadge(session, state.asks);

	return (
		<div className="vo-head">
			<span className={`dot ${badge.dot}`} />
			{isRenaming ? (
				<RenameSession
					sessionRef={session.ref}
					current={readSessionLabel(state, session.ref)}
					dispatch={dispatch}
					onDone={() => setIsRenaming(false)}
				/>
			) : (
				<h1 title={readRefTitle(state, session.ref)}>
					{session.isChat ? readSessionLabel(state, session.ref) : 'Main session'}
				</h1>
			)}
			<span className="m" title={readRefTitle(state, session.ref)}>
				{session.isChat
					? describeSessionMeta(state, session, now)
					: `${readSessionLabel(state, session.ref)} · ${describeSessionMeta(state, session, now)}`}
			</span>
			<div className="row-actions">
				{(session.status === 'running' || session.status === 'blocked') && (
					<button
						type="button"
						className="btn sm"
						title="Or say “stop”"
						onClick={() => dispatch({ type: 'interrupt', ref: session.ref })}
					>
						Stop turn
					</button>
				)}
				<button type="button" className="btn sm ghost rename" onClick={() => setIsRenaming(true)}>
					Rename
				</button>
				<button
					type="button"
					className="btn sm ghost toggle-active"
					onClick={() => dispatch({ type: isOn ? 'deactivate' : 'activate', ref: session.ref })}
				>
					{isOn ? 'Deactivate' : 'Activate'}
				</button>
				{session.isChat && (
					<RemoveChat session={session} dispatch={dispatch} state={removal} onState={setRemoval} />
				)}
			</div>
		</div>
	);
};

// A task's header: the way back to the main session, its number and title, and its status.
const TaskHead = ({ session, state, dispatch, now }: HeadProps) => {
	const task = readTask(state, session.ref);
	const main = baseRef(session.ref);

	return (
		<div className="vo-head ws-task-head">
			<button
				type="button"
				className="ws-back"
				onClick={() => dispatch({ type: 'switch_view', view: { kind: 'session', ref: main } })}
			>
				‹ Main session
			</button>
			{task && <i className={`dot ${TASK_DOT[task.status]}`} />}
			<h1 title={readRefTitle(state, session.ref)}>
				<span className="id">{task?.n}</span>
				{task?.title ?? session.label}
			</h1>
			<span className="m">{task ? describeTaskMeta(task, now) : ''}</span>
		</div>
	);
};

export const Cockpit = ({ session, state, dispatch }: CockpitProps) => {
	const [isNewTaskOpen, setIsNewTaskOpen] = useState(false);
	const dialogs = useSessionDialogs(session, state);
	const now = useNow();
	const isTask = isTaskRef(session.ref);
	const main = state.sessions[baseRef(session.ref)] ?? session;
	const task = readTask(state, session.ref);
	const head = { session, state, dispatch, now };

	return (
		<section
			className={`vo-view vo-session ws-cockpit ${isTask ? 'is-task' : ''}`}
			aria-label="session"
		>
			<div className="ws-cols">
				<div className="ws-col">
					{isTask ? <TaskHead {...head} /> : <MainHead {...head} />}
					<SessionStateRow state={state} sessionRef={session.ref} dispatch={dispatch} />
					<SessionStream
						sessionRef={session.ref}
						session={session}
						className="vo-stream stream"
						hasAsk={state.asks.some((ask) => ask.ref === session.ref)}
						openFor={dialogs.openFor}
						peerRunFor={dialogs.peerRunFor}
						leading={
							task && (
								<TaskStatusBlock
									task={task}
									taskRef={session.ref}
									session={session}
									dispatch={dispatch}
									now={now}
								/>
							)
						}
					>
						{!isTask && <StoppedNote session={session} isOn={isActive(state, session.ref)} />}
					</SessionStream>
				</div>
				<WorkstreamSidebar
					state={state}
					main={main}
					current={session.ref}
					dispatch={dispatch}
					onNewTask={() => setIsNewTaskOpen(true)}
				>
					<SessionExtras
						state={state}
						main={main}
						session={session}
						dispatch={dispatch}
						dialogs={dialogs}
					/>
				</WorkstreamSidebar>
			</div>
			{isNewTaskOpen && (
				<NewTaskSheet
					state={state}
					dispatch={dispatch}
					workstream={main.ref}
					onClose={() => setIsNewTaskOpen(false)}
				/>
			)}
			{dialogs.dialogs}
		</section>
	);
};
