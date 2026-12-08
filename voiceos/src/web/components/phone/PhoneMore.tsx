// ⋯ on a phone: what the desktop keeps in the workstream's sidebar, full screen — the session's mode,
// model and context, its running agents, the tools and a new task, the dev servers, where it runs — then
// rename and deactivate (a task has neither: it belongs to its workstream). Local to this page:
// opening it moves no other tab.
import { type KeyboardEvent, useState } from 'react';
import { isActive } from '../../../shared/active.js';
import { baseRef, isTaskRef } from '../../../shared/machine-ref.js';
import { readSessionLabel } from '../../../shared/machines.js';
import type { ClientMessage, Session, State } from '../../../shared/protocol.js';
import type { Dispatch } from '../../types.js';
import { type Removal, RemoveChat } from '../Cockpit.js';
import { ContextMeter } from '../ContextMeter.js';
import { ModeChip, readModeChipProps } from '../ModeChip.js';
import { ModelChip, readModelChipProps } from '../ModelChip.js';
import { RenameSession } from '../RenameSession.js';
import { AgentsBadge } from '../workstream/AgentsBadge.js';
import { WorkstreamDevServers } from '../workstream/WorkstreamDevServers.js';
import { ToolsSection } from '../workstream/ToolsSection.js';
import { SessionTitle } from './PhoneTopBar.js';

interface PhoneMoreProps {
	session: Session;
	state: State;
	dispatch: Dispatch;
	send: (message: ClientMessage) => void;
	onNewTask: () => void;
	onOpenAgent: (ref: string, taskId: string) => void;
	onClose: () => void;
}

export const PhoneMore = ({
	session,
	state,
	dispatch,
	send,
	onNewTask,
	onOpenAgent,
	onClose,
}: PhoneMoreProps) => {
	const [isRenaming, setIsRenaming] = useState(false);
	const [removal, setRemoval] = useState<Removal>(null);
	const isOn = isActive(state, session.ref);
	const isTask = isTaskRef(session.ref);
	const main = state.sessions[baseRef(session.ref)] ?? session;

	// Esc closes this view only; the page's own Esc would leave the session.
	const handleKey = (event: KeyboardEvent<HTMLDivElement>) => {
		if (event.key === 'Escape' && !event.defaultPrevented) {
			event.preventDefault();
			onClose();
		}
	};

	return (
		<section className="mpanel" aria-label="Session details" onKeyDown={handleKey}>
			<header className="mtop">
				<span />
				<SessionTitle state={state} session={session} />
				<button type="button" className="done" onClick={onClose}>
					Done
				</button>
			</header>
			<div className={`scroll ws-side vo-panels ${isTask ? 'is-task' : ''}`}>
				<section className="ws-sec" aria-label="Session">
					<div className="mchips">
						<ModeChip {...readModeChipProps(state, session.ref, send)} />
						<ModelChip {...readModelChipProps(state, session.ref, send)} />
						{session.context && (
							<ContextMeter sessionRef={session.ref} context={session.context} send={send} />
						)}
						<AgentsBadge state={state} sessionRef={session.ref} onOpen={onOpenAgent} />
					</div>
				</section>
				{!main.isChat && (
					<>
						<ToolsSection tools={state.tools} workstream={main.ref} dispatch={dispatch} />
						<section className="ws-sec" aria-label="New task">
							<button
								type="button"
								className="btn"
								onClick={() => {
									onClose();
									onNewTask();
								}}
							>
								New task
							</button>
						</section>
					</>
				)}
				<WorkstreamDevServers state={state} main={main} session={session} dispatch={dispatch} />
				<section className="ws-sec" aria-label="Where">
					<h3>Where</h3>
					<p className="m">{session.cwd}</p>
					{session.dirs.map((dir) => (
						<p key={dir} className="m">
							{dir}
						</p>
					))}
				</section>
				{!isTask && (
					<div className="mfoot">
						{isRenaming ? (
							<RenameSession
								sessionRef={session.ref}
								current={readSessionLabel(state, session.ref)}
								dispatch={dispatch}
								onDone={() => setIsRenaming(false)}
							/>
						) : (
							<>
								<button type="button" className="btn" onClick={() => setIsRenaming(true)}>
									Rename
								</button>
								<button
									type="button"
									className="btn"
									onClick={() =>
										dispatch({ type: isOn ? 'deactivate' : 'activate', ref: session.ref })
									}
								>
									{isOn ? 'Deactivate' : 'Activate'}
								</button>
								{session.isChat && (
									<RemoveChat
										session={session}
										dispatch={dispatch}
										state={removal}
										onState={setRemoval}
									/>
								)}
							</>
						)}
					</div>
				)}
			</div>
		</section>
	);
};
