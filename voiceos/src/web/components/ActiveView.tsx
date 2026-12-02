// Home, where Voice OS opens: every workstream under its project, each with what its main session is
// doing and its task counts; an inactive one activates from its row. The groups the top bar draws
// come first, each its own list in its colour, in the bar's order. Beside them what waits on you
// (sessions that asked, tasks done or stuck), every machine as a way into its page, and the words
// that do the same.
import { useCallback, useState } from 'react';
import { listActiveMissing } from '../../shared/active.js';
import { findGroup } from '../../shared/groups.js';
import { baseRef, LOCAL_MACHINE, readMachine } from '../../shared/machine-ref.js';
import {
	isMachineReachable,
	listMachineIds,
	listWaitingRefs,
	readMachineTitle,
	readSessionLabel,
} from '../../shared/machines.js';
import type { SessionGroup, State } from '../../shared/protocol.js';
import { TASK_STATUS_LABELS } from '../../shared/tasks.js';
import { countOf } from '../count.js';
import {
	describeCounts,
	describeMissingActive,
	describeSessionBadge,
	readRefTitle,
} from '../derive.js';
import type { Dispatch } from '../types.js';
import { type Spot, useMenuPress } from '../use-menu-press.js';
import {
	describeHomeLead,
	describeNow,
	describeTaskCounts,
	type HomeGroup,
	type HomeWorkstream,
	listHomeSections,
	listTasksWaitingOnYou,
	TASK_DOT,
} from '../workstream.js';
import { GroupNamePopover } from './GroupNamePopover.js';
import { GroupMenu } from './TabMenu.js';
import { UpgradeNotice } from './UpgradeNotice.js';

interface ActiveViewProps {
	state: State;
	dispatch: Dispatch;
	onNewWorkstream: () => void;
}

// Things to say that do what this page's buttons do.
const SAY_IT = ['“Open checkout”', '“What’s waiting on me?”', '“New task: check the cart totals”'];

interface RowProps {
	state: State;
	dispatch: Dispatch;
	row: HomeWorkstream;
}

const WorkstreamRow = ({ state, dispatch, row }: RowProps) => {
	const session = state.sessions[row.ref];

	if (!session) {
		return null;
	}

	const badge = describeSessionBadge(session, state.asks);
	const machine = readMachine(row.ref);
	const open = () => dispatch({ type: 'switch_view', view: { kind: 'session', ref: row.ref } });

	return (
		<div
			className={['ws-home-row', row.isActive ? '' : 'off', badge.isAlarm ? 'waiting' : '']
				.filter(Boolean)
				.join(' ')}
			data-ref={row.ref}
		>
			<button
				type="button"
				className="ws-home-open"
				title={readRefTitle(state, row.ref)}
				onClick={open}
			>
				<i className={`dot ${row.isActive ? badge.dot : 'ring'}`} />
				<b>
					{row.name}
					{machine !== LOCAL_MACHINE && (
						<small className="ws-home-mach">{readMachineTitle(state, machine)}</small>
					)}
				</b>
				<span className="ws-home-now">{describeNow(state, row.ref)}</span>
				<span className="ws-home-cnt">{describeTaskCounts(row)}</span>
			</button>
			{!row.isActive && (
				<button
					type="button"
					className="btn sm"
					onClick={() => dispatch({ type: 'activate', ref: row.ref })}
				>
					Activate
				</button>
			)}
		</div>
	);
};

interface GroupSectionProps {
	state: State;
	dispatch: Dispatch;
	section: HomeGroup;
	onOpen: () => void;
	onMenu: (spot: Spot) => void;
}

// Its head opens the group (a right-click or long press: its menu), as its chip in the bar does.
const GroupSection = ({ state, dispatch, section, onOpen, onMenu }: GroupSectionProps) => {
	const press = useMenuPress(onMenu);
	const { group, workstreams } = section;

	return (
		<section
			className="ws-home-group"
			data-group={group.id}
			data-color={group.color}
			aria-label={group.name}
		>
			<button
				type="button"
				className="ws-home-gh ws-home-ghead"
				title={`Open ${group.name}`}
				{...press}
				onClick={onOpen}
			>
				<span className="ws-home-swatch" aria-hidden="true" />
				<h2>{group.name}</h2>
				<span>{countOf(workstreams.length, 'session')}</span>
				<span className="ws-home-gopen">Open group ›</span>
			</button>
			<div className="ws-home-grp">
				{workstreams.map((row) => (
					<WorkstreamRow key={row.ref} state={state} dispatch={dispatch} row={row} />
				))}
			</div>
		</section>
	);
};

type HomeMenu =
	| { kind: 'menu'; id: string; spot: Spot }
	| { kind: 'rename'; id: string; spot: Spot };

// Sessions that asked, then tasks done or stuck: each opens where it waits.
const WaitingList = ({ state, dispatch }: { state: State; dispatch: Dispatch }) => {
	const sessions = listWaitingRefs(state).filter((ref) => state.sessions[ref]);
	const tasks = listTasksWaitingOnYou(state).filter(({ ref }) => !sessions.includes(ref));

	if (sessions.length === 0 && tasks.length === 0) {
		return null;
	}

	const open = (ref: string) => dispatch({ type: 'switch_view', view: { kind: 'session', ref } });

	return (
		<section className="ws-home-side" aria-label="Waiting on you">
			<h2>Waiting on you</h2>
			{sessions.map((ref) => (
				<button key={ref} type="button" className="ws-wait" onClick={() => open(ref)}>
					<i className="dot needs" />
					<span>
						<b>{readSessionLabel(state, ref)}</b>
						<small>{describeNow(state, ref)}</small>
					</span>
				</button>
			))}
			{tasks.map(({ ref, task }) => (
				<button key={ref} type="button" className="ws-wait" onClick={() => open(ref)}>
					<i className={`dot ${TASK_DOT[task.status]}`} />
					<span>
						<b>{task.title}</b>
						<small>
							{readSessionLabel(state, baseRef(ref))} ·{' '}
							{task.status === 'done'
								? 'done, ready to hand over'
								: TASK_STATUS_LABELS[task.status].toLowerCase()}
						</small>
					</span>
				</button>
			))}
		</section>
	);
};

// Active sessions crew no longer lists here (their machine out of reach, gone): each comes back
// when it is listed again, or is deactivated.
const MissingList = ({ state, dispatch }: { state: State; dispatch: Dispatch }) => {
	const missing = listActiveMissing(state);

	if (missing.length === 0) {
		return null;
	}

	return (
		<section className="ws-home-group" aria-label="Not here">
			<div className="ws-home-gh">
				<h2>Not here</h2>
				<span>Each starts again when it's back</span>
			</div>
			<div className="ws-home-grp">
				{missing.map((ref) => (
					<div key={ref} className="ws-home-row off missing" data-ref={ref}>
						<span className="ws-home-open">
							<i className="dot ring" />
							<b>{readSessionLabel(state, ref)}</b>
							<span className="ws-home-now">{describeMissingActive(state, ref)}</span>
							<span />
						</span>
						<button
							type="button"
							className="btn sm ghost"
							onClick={() => dispatch({ type: 'deactivate', ref })}
						>
							Deactivate
						</button>
					</div>
				))}
			</div>
		</section>
	);
};

const Machines = ({ state, dispatch }: { state: State; dispatch: Dispatch }) => (
	<section className="vo-machines" aria-label="Machines">
		<h2>Machines</h2>
		{listMachineIds(state).map((id) => {
			const isLocal = id === LOCAL_MACHINE;
			const isUp = isLocal || isMachineReachable(state, id);

			return (
				<button
					type="button"
					key={id}
					className="vo-machine-card"
					data-machine={id}
					onClick={() => dispatch({ type: 'switch_view', view: { kind: 'activate', machine: id } })}
				>
					<span className="vo-machine-top">
						<span className={`dot ${isUp ? 'ok' : 'ask'}`} />
						<b>{readMachineTitle(state, id)}</b>
						{isLocal ? (
							<span className="chip ok">main</span>
						) : (
							<span className="vo-host">{state.machines[id]?.host}</span>
						)}
					</span>
					<span className="vo-machine-counts">
						{isUp ? describeCounts(state, id) : (state.machines[id]?.detail ?? 'not reachable')}
					</span>
				</button>
			);
		})}
	</section>
);

export const ActiveView = ({ state, dispatch, onNewWorkstream }: ActiveViewProps) => {
	const { groups, projects } = listHomeSections(state);
	const [menu, setMenu] = useState<HomeMenu | null>(null);
	const closeMenu = useCallback(() => setMenu(null), []);
	const menuGroup = menu ? findGroup(state.groups, menu.id) : null;

	// Opening a group from Home also brings its first member on screen: the bar alone changing would
	// read as nothing happening.
	const openGroup = (group: SessionGroup) => {
		dispatch({ type: 'open_group', id: group.id });
		const first = groups.find((section) => section.group.id === group.id)?.workstreams[0];

		if (first) {
			dispatch({ type: 'switch_view', view: { kind: 'session', ref: first.ref } });
		}
	};

	return (
		<section className="vo-view vo-home" aria-label="Home">
			<UpgradeNotice state={state} dispatch={dispatch} />
			<div className="vo-head">
				<div className="vo-head-text">
					<h1>Home</h1>
					<span className="vo-lead">{describeHomeLead(state)}</span>
				</div>
				<div className="row-actions">
					<button type="button" className="btn big" onClick={onNewWorkstream}>
						New workstream
					</button>
				</div>
			</div>
			<div className="vo-home-body">
				<div className="vo-home-main">
					{groups.map((section) => (
						<GroupSection
							key={section.group.id}
							state={state}
							dispatch={dispatch}
							section={section}
							onOpen={() => openGroup(section.group)}
							onMenu={(spot) => setMenu({ kind: 'menu', id: section.group.id, spot })}
						/>
					))}
					{groups.length === 0 && projects.length === 0 ? (
						<div className="vo-empty">
							<b>No workstreams yet</b>
							<p>
								A workstream is a line of work: its repos, one checkout and a main session, with
								tasks beside it. Make one in Set up.
							</p>
							<button type="button" className="btn primary" onClick={onNewWorkstream}>
								New workstream
							</button>
						</div>
					) : (
						projects.map((project) => (
							<section
								key={project.name}
								className="ws-home-group"
								aria-label={project.name || 'Plain sessions'}
							>
								<div className="ws-home-gh">
									<h2>{project.name || 'Plain sessions'}</h2>
									<span>
										{countOf(project.workstreams.length, project.name ? 'workstream' : 'session')}
									</span>
								</div>
								<div className="ws-home-grp">
									{project.workstreams.map((row) => (
										<WorkstreamRow key={row.ref} state={state} dispatch={dispatch} row={row} />
									))}
								</div>
							</section>
						))
					)}
					<MissingList state={state} dispatch={dispatch} />
				</div>
				<aside className="vo-home-side">
					<WaitingList state={state} dispatch={dispatch} />
					<Machines state={state} dispatch={dispatch} />
					<section className="vo-say" aria-label="Or just say it">
						<h2>Or just say it</h2>
						{SAY_IT.map((line) => (
							<p key={line}>{line}</p>
						))}
					</section>
				</aside>
			</div>
			{menu?.kind === 'menu' && menuGroup && (
				<GroupMenu
					state={state}
					dispatch={dispatch}
					group={menuGroup}
					spot={menu.spot}
					onClose={closeMenu}
					onOpen={() => openGroup(menuGroup)}
					onRename={() => setMenu({ kind: 'rename', id: menuGroup.id, spot: menu.spot })}
				/>
			)}
			{menu?.kind === 'rename' && menuGroup && (
				<GroupNamePopover
					mode="rename"
					spot={menu.spot}
					initialName={menuGroup.name}
					onSubmit={(name) => {
						dispatch({ type: 'update_group', id: menuGroup.id, name });
						closeMenu();
					}}
					onCancel={closeMenu}
				/>
			)}
		</section>
	);
};
