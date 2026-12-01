// The workstream's sidebar, the same beside its main session and beside every task: its tools, the
// main session, its tasks, then its dev servers, the sub-agents at work on screen, and other
// sessions' asks of it.
import type { ReactNode } from 'react';
import type { Session, State } from '../../../shared/protocol.js';
import { describeSessionBadge } from '../../derive.js';
import type { Dispatch } from '../../types.js';
import { useNow } from '../../use-now.js';
import { describeMainRow } from '../../workstream.js';
import { ToolsSection } from './ToolsSection.js';
import { TasksSection } from './TasksSection.js';

interface WorkstreamSidebarProps {
	state: State;
	// The workstream's main session.
	main: Session;
	// The session on screen: the main session or one of its tasks.
	current: string;
	dispatch: Dispatch;
	onNewTask: () => void;
	// Dev servers, agents, asks: drawn last.
	children?: ReactNode;
}

export const WorkstreamSidebar = ({
	state,
	main,
	current,
	dispatch,
	onNewTask,
	children,
}: WorkstreamSidebarProps) => {
	const now = useNow();
	const badge = describeSessionBadge(main, state.asks);
	const isMainOn = current === main.ref;

	return (
		<aside className="ws-side vo-panels" aria-label="Workstream">
			<ToolsSection tools={state.tools} workstream={main.ref} dispatch={dispatch} />
			<section className="ws-sec ws-main">
				<button
					type="button"
					className={`ws-row ${isMainOn ? 'on' : ''} ${badge.isAlarm ? 'need' : ''}`}
					data-ref={main.ref}
					aria-current={isMainOn}
					onClick={() =>
						dispatch({ type: 'switch_view', view: { kind: 'session', ref: main.ref } })
					}
				>
					<i className={`dot ${badge.dot}`} />
					<span className="ti">Main session</span>
					<span />
					<span className="sub">{describeMainRow(state, main, badge)}</span>
				</button>
			</section>
			<TasksSection
				state={state}
				workstream={main.ref}
				current={current}
				dispatch={dispatch}
				now={now}
				onNewTask={onNewTask}
			/>
			{children}
		</aside>
	);
};
