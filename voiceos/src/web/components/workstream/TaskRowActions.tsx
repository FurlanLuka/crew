// A task row's own controls (taskRowActions). On a desktop they are a small toolbar in the row's
// right slot, shown on hover or keyboard focus, left of the agents badge when there is one: the
// badge never moves and stays one press from its list. The title's line gives them room (an
// ellipsis, never a taller row). Close asks first in a line under the row. A phone has no hover: a ⋯ in the slot opens
// the same actions in a sheet. Siblings of the row's button, never inside it, so a press never
// selects the row.
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import type { TaskInfo } from '../../../shared/tasks.js';
import type { Dispatch } from '../../types.js';
import {
	type TaskActionKind,
	type TaskRowAction,
	type TaskRowIcon,
	taskRowActions,
	toTaskAction,
} from '../../workstream.js';
import { CloseIcon, HandOverIcon, MoreIcon, PlayIcon, ReopenIcon, StopIcon } from '../icons.js';

// crew answers in the next listing; a refusal changes nothing, so the guard gives up on its own.
const PENDING_MS = 10_000;

const ICONS: Record<TaskRowIcon, () => ReactNode> = {
	play: PlayIcon,
	stop: StopIcon,
	hand: HandOverIcon,
	close: CloseIcon,
	reopen: ReopenIcon,
};

// What the listing changes when an action lands: a new one means the action is done.
const readTaskSignature = (task: TaskInfo): string =>
	[task.status, task.closed ?? '', task.handed ?? '', task.updated].join('|');

export interface PendingGuard {
	pending: TaskActionKind | null;
	run: (action: TaskActionKind) => void;
}

// One action at a time per row, held until the task's record changes or the guard times out.
export const usePendingAction = (
	task: TaskInfo,
	taskRef: string,
	dispatch: Dispatch,
): PendingGuard => {
	const [held, setHeld] = useState<{ action: TaskActionKind; signature: string } | null>(null);
	const signature = readTaskSignature(task);
	const pending = held && held.signature === signature ? held.action : null;

	useEffect(() => {
		if (!pending) {
			return;
		}

		const timer = setTimeout(() => setHeld(null), PENDING_MS);

		return () => clearTimeout(timer);
	}, [pending]);

	return {
		pending,
		run: (action) => {
			if (pending) {
				return;
			}

			setHeld({ action, signature });
			dispatch(toTaskAction(action, taskRef));
		},
	};
};

const labelFor = (action: TaskRowAction, task: TaskInfo): string => `${action.label} #${task.n}`;

interface CloseConfirmProps {
	text: string;
	isPending: boolean;
	onConfirm: () => void;
	onCancel: () => void;
}

const CloseConfirm = ({ text, isPending, onConfirm, onCancel }: CloseConfirmProps) => {
	const keepRef = useRef<HTMLButtonElement | null>(null);

	// Once, on asking: the row re-renders every tick and must not pull focus back.
	useEffect(() => keepRef.current?.focus(), []);

	// Esc keeps the task and stays on the page: the page's own Esc would leave the session.
	const handleKey = (event: KeyboardEvent<HTMLFieldSetElement>) => {
		if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			onCancel();
		}
	};

	return (
		<fieldset className="ws-rowconfirm" aria-label="Close the task?" onKeyDown={handleKey}>
			<p>{text}</p>
			<div className="ws-rowconfirm-acts">
				<button type="button" className="btn sm danger" disabled={isPending} onClick={onConfirm}>
					Close task
				</button>
				<button type="button" className="btn sm ghost" ref={keepRef} onClick={onCancel}>
					Keep it
				</button>
			</div>
		</fieldset>
	);
};

interface TaskRowActionsProps {
	task: TaskInfo;
	guard: PendingGuard;
	// The row's agents badge, last in the slot: it keeps its place.
	badge?: ReactNode;
}

// The desktop's slot and, while asked, the close confirm under the row.
export const TaskRowActions = ({ task, guard, badge }: TaskRowActionsProps) => {
	const [confirming, setConfirming] = useState<TaskRowAction | null>(null);
	const actions = taskRowActions(task);

	const press = (action: TaskRowAction) => {
		if (action.confirm) {
			setConfirming(action);

			return;
		}

		guard.run(action.action);
	};

	return (
		<>
			<span className="ws-rowslot">
				<span className="ws-rowacts">
					{actions.map((action) => {
						const Icon = ICONS[action.icon];

						return (
							<button
								key={action.action}
								type="button"
								className="ws-rowact"
								data-action={action.action}
								aria-label={labelFor(action, task)}
								title={action.label}
								disabled={guard.pending !== null}
								aria-busy={guard.pending === action.action}
								onClick={() => press(action)}
							>
								<Icon />
							</button>
						);
					})}
				</span>
				{badge}
			</span>
			{confirming?.confirm && (
				<CloseConfirm
					text={confirming.confirm}
					isPending={guard.pending !== null}
					onConfirm={() => {
						setConfirming(null);
						guard.run(confirming.action);
					}}
					onCancel={() => setConfirming(null)}
				/>
			)}
		</>
	);
};

interface TaskActionSheetProps {
	task: TaskInfo;
	guard: PendingGuard;
	onClose: () => void;
}

// A phone's sheet of the same actions, from the bottom; Close asks inside it.
const TaskActionSheet = ({ task, guard, onClose }: TaskActionSheetProps) => {
	const [confirming, setConfirming] = useState<TaskRowAction | null>(null);
	const actions = taskRowActions(task);

	const run = (action: TaskActionKind) => {
		guard.run(action);
		onClose();
	};

	return (
		// biome-ignore lint/a11y/useKeyWithClickEvents: a backdrop tap; the keyboard's Esc is the dialog's own cancel.
		<dialog
			className="ws-tasksheet"
			aria-label={`Task #${task.n}`}
			ref={(dialog) => {
				if (dialog && !dialog.open) {
					dialog.showModal();
				}
			}}
			onClose={onClose}
			// A tap on the backdrop is a tap on the dialog itself.
			onClick={(event) => event.target === event.currentTarget && onClose()}
		>
			<p className="ws-tasksheet-cap">
				<span className="id">#{task.n}</span> {task.title}
			</p>
			{confirming?.confirm ? (
				<>
					<p className="ws-tasksheet-ask">{confirming.confirm}</p>
					<button
						type="button"
						className="btn danger ws-tasksheet-btn"
						onClick={() => run(confirming.action)}
					>
						Close task
					</button>
					<button
						type="button"
						className="btn ghost ws-tasksheet-btn"
						onClick={() => setConfirming(null)}
					>
						Keep it
					</button>
				</>
			) : (
				actions.map((action) => {
					const Icon = ICONS[action.icon];

					return (
						<button
							key={action.action}
							type="button"
							className="ws-tasksheet-act"
							data-action={action.action}
							disabled={guard.pending !== null}
							onClick={() => (action.confirm ? setConfirming(action) : run(action.action))}
						>
							<Icon />
							{action.label}
						</button>
					);
				})
			)}
		</dialog>
	);
};

interface TaskRowMoreProps {
	task: TaskInfo;
	guard: PendingGuard;
	badge?: ReactNode;
}

// A phone's slot: the badge, then the ⋯ at the far right.
export const TaskRowMore = ({ task, guard, badge }: TaskRowMoreProps) => {
	const [isOpen, setIsOpen] = useState(false);

	return (
		<span className="ws-rowslot">
			{badge}
			<button
				type="button"
				className="ws-rowmore"
				aria-label={`Actions for #${task.n}`}
				aria-haspopup="dialog"
				aria-expanded={isOpen}
				disabled={guard.pending !== null}
				onClick={() => setIsOpen(true)}
			>
				<MoreIcon />
			</button>
			{isOpen && <TaskActionSheet task={task} guard={guard} onClose={() => setIsOpen(false)} />}
		</span>
	);
};
