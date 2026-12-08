// A workstream on a phone. Its main session is the conversation with the workstream's tasks above
// it, in a strip of their own; a task is its own screen, tinted, its status block first. What it waits on (a question, a
// permission, a call auto mode blocked) is the last thing in the history, not part of the bar; ⋯
// opens PhoneMore, with the tools and a new task.
import { useState } from 'react';
import { isActive } from '../../../shared/active.js';
import { baseRef, isTaskRef } from '../../../shared/machine-ref.js';
import type { ClientMessage, Session, State } from '../../../shared/protocol.js';
import { readLabel } from '../../../state/helpers.js';
import { readScreenAsk, readScreenDenial } from '../../screen-asks.js';
import type { Dispatch } from '../../types.js';
import { useNow } from '../../use-now.js';
import { readTask } from '../../workstream.js';
import { AskDock } from '../AskDock.js';
import { StoppedNote } from '../Cockpit.js';
import { DenialSheet } from '../DenialSheet.js';
import { SessionStateRow } from '../SessionStateRow.js';
import { SessionStream, readSessionStream } from '../SessionStream.js';
import { useSessionDialogs } from '../use-session-dialogs.js';
import { NewTaskSheet } from '../workstream/NewTaskSheet.js';
import { TasksSection } from '../workstream/TasksSection.js';
import { TaskStatusBlock } from '../workstream/TaskStatusBlock.js';
import { PhoneMore } from './PhoneMore.js';
import { PhoneQueue } from './PhoneQueue.js';

interface PhoneSessionProps {
	session: Session;
	state: State;
	dispatch: Dispatch;
	send: (message: ClientMessage) => void;
	isMoreOpen: boolean;
	onCloseMore: () => void;
}

export const PhoneSession = ({
	session,
	state,
	dispatch,
	send,
	isMoreOpen,
	onCloseMore,
}: PhoneSessionProps) => {
	const [isNewTaskOpen, setIsNewTaskOpen] = useState(false);
	const dialogs = useSessionDialogs(session, state);
	const now = useNow();
	const ask = readScreenAsk(state);
	const denial = readScreenDenial(state);
	const isTask = isTaskRef(session.ref);
	const task = readTask(state, session.ref);
	const workstream = baseRef(session.ref);
	const statusBlock = task && (
		<TaskStatusBlock
			task={task}
			taskRef={session.ref}
			session={session}
			dispatch={dispatch}
			now={now}
		/>
	);

	return (
		<section className={`vo-view vo-session ${isTask ? 'is-task' : ''}`} aria-label="session">
			<SessionStateRow state={state} sessionRef={session.ref} dispatch={dispatch} />
			{/* Above the history, never inside it: a long conversation keeps them in reach. */}
			{!isTask && !session.isChat && (
				<div className="ph-tasks">
					<TasksSection
						state={state}
						workstream={workstream}
						current={session.ref}
						dispatch={dispatch}
						now={now}
						onOpenAgent={dialogs.openAgent}
						onNewTask={() => setIsNewTaskOpen(true)}
						isPhone
					/>
				</div>
			)}
			<SessionStream
				sessionRef={session.ref}
				stream={readSessionStream(
					session,
					state.asks.some((pending) => pending.ref === session.ref),
				)}
				className="vo-stream stream"
				openFor={dialogs.openFor}
				peerRunFor={dialogs.peerRunFor}
				leading={statusBlock}
			>
				{!isTask && <StoppedNote session={session} isOn={isActive(state, session.ref)} />}
				{denial && (
					<DenialSheet denial={denial} label={readLabel(state, denial.ref)} dispatch={dispatch} />
				)}
				{ask && <AskDock ask={ask} label={readLabel(state, ask.ref)} dispatch={dispatch} />}
			</SessionStream>
			{/* Mounted only while something is queued, so the next queue always starts folded. */}
			{session.queue.length > 0 && <PhoneQueue session={session} dispatch={dispatch} />}
			{isMoreOpen && (
				<PhoneMore
					session={session}
					state={state}
					dispatch={dispatch}
					send={send}
					onNewTask={() => setIsNewTaskOpen(true)}
					onOpenAgent={dialogs.openAgent}
					onClose={onCloseMore}
				/>
			)}
			{isNewTaskOpen && (
				<NewTaskSheet
					state={state}
					dispatch={dispatch}
					workstream={workstream}
					onClose={() => setIsNewTaskOpen(false)}
				/>
			)}
			{dialogs.dialogs}
		</section>
	);
};
