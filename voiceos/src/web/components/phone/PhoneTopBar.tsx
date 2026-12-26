// The phone's top bar. Home: the other two tabs (an installed app has no address bar to reach them by), New
// and the gear, over Home's large title. A session: back, its name with its state
// dot and where it runs, and ⋯ for everything the desktop keeps beside the stream. Any other screen
// (Settings, a machine's page): back and its title.
import { readMachineTitle, readSessionLabel } from '../../../shared/machines.js';
import type { Session, State } from '../../../shared/protocol.js';
import { describeSessionBadge, describeSessionMeta } from '../../derive.js';
import type { Half } from '../../home/prefs.js';
import type { Dispatch } from '../../types.js';
import { useNow } from '../../use-now.js';
import { describeTaskMeta, readTask, taskDotOf } from '../../workstream.js';
import { GearIcon } from '../GearIcon.js';
import { NewMenu } from '../NewMenu.js';
import { BackIcon, DotsIcon } from './phone-icons.js';

interface PhoneTopBarProps {
	state: State;
	dispatch: Dispatch;
	onBack: () => void;
	onNewSession: () => void;
	onMore: () => void;
	onPick: (half: Half) => void;
}

const BackButton = ({ onBack }: { onBack: () => void }) => (
	<button type="button" className="ic" aria-label="Back" onClick={onBack}>
		<BackIcon />
	</button>
);

interface SessionTitleProps {
	state: State;
	session: Session;
}

export const SessionTitle = ({ state, session }: SessionTitleProps) => {
	const now = useNow();
	const badge = describeSessionBadge(session, state.asks);
	// A task is titled by itself, its status beside it: never as its workstream.
	const task = readTask(state, session.ref);

	return (
		<div className="ttl">
			<b>
				<i className={`dot ${task ? taskDotOf(task) : badge.dot}`} aria-hidden="true" />
				<span>{task ? `${task.n} · ${task.title}` : readSessionLabel(state, session.ref)}</span>
			</b>
			<span className="m">
				{task ? describeTaskMeta(task, now) : describeSessionMeta(state, session, now)}
			</span>
		</div>
	);
};

const readScreenTitle = (state: State): string => {
	const { view } = state;

	if (view.kind === 'settings') {
		return 'Settings';
	}

	return view.kind === 'activate' && view.machine
		? readMachineTitle(state, view.machine)
		: 'Workstreams';
};

export const PhoneTopBar = ({
	state,
	dispatch,
	onBack,
	onNewSession,
	onMore,
	onPick,
}: PhoneTopBarProps) => {
	const { view } = state;
	const session = view.kind === 'session' ? state.sessions[view.ref] : undefined;

	if (session) {
		return (
			<header className="mtop">
				<BackButton onBack={onBack} />
				<SessionTitle state={state} session={session} />
				<button type="button" className="ic fill" aria-label="More" onClick={onMore}>
					<DotsIcon />
				</button>
			</header>
		);
	}

	if (view.kind === 'active') {
		return (
			<header className="mtop home">
				<span />
				<span className="acts">
					<button type="button" className="tab-go" onClick={() => onPick('setup')}>
						Set up
					</button>
					<button type="button" className="tab-go" onClick={() => onPick('os')}>
						Voice OS
					</button>
					<NewMenu state={state} dispatch={dispatch} onNewSession={onNewSession} />
					<button
						type="button"
						className="ic"
						aria-label="Settings"
						onClick={() => dispatch({ type: 'switch_view', view: { kind: 'settings' } })}
					>
						<GearIcon size={18} />
					</button>
				</span>
			</header>
		);
	}

	return (
		<header className="mtop">
			<BackButton onBack={onBack} />
			<div className="ttl">
				<b>
					<span>{readScreenTitle(state)}</span>
				</b>
			</div>
			<span />
		</header>
	);
};
