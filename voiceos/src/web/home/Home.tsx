// Home: the crew wordmark and three frosted cards, Chat, Set up and Voice OS. The last choice is outlined
// and focused, so Enter goes straight in. On a first run Home is the first run instead.
import { useEffect, useRef, useState } from 'react';
import { listActiveRefs } from '../../shared/active.js';
import { LOCAL_MACHINE } from '../../shared/machine-ref.js';
import { listWaitingRefs } from '../../shared/machines.js';
import type { State } from '../../shared/protocol.js';
import { useCrew } from '../setup/api.js';
import {
	type OnboardingDecision,
	decideFirstRun,
	decideOnboarding,
	describeSetupMeta,
} from '../setup/derive.js';
import type { CrewProject, CrewWorktree } from '../setup/types.js';
import { countOf } from '../count.js';
import { type KeyStatusRow, readOptionalKeyState } from '../keys.js';
import { FirstRun } from './FirstRun.js';
import { type Half, readAlwaysChat, readLastHalf, writeAlwaysChat } from './prefs.js';

interface HomeProps {
	state: State;
	onPick: (half: Half) => void;
	// Once per visit, when crew's reads arrive: whether this is a first run (no worktree yet, or its
	// one worktree still installing).
	onStage?: (isFirstRun: boolean) => void;
	openVoice: (ref: string) => void;
	askClaude: (prompt: string) => void;
	goSetup: () => void;
	goImport: () => void;
	// The first run is over on this Mac: finished, skipped, or crew already had worktrees.
	markOnboarded: () => void;
}

const describeChatMeta = (state: State): string => {
	const active = listActiveRefs(state);
	const waiting = listWaitingRefs(state).filter((ref) => active.includes(ref)).length;

	return [`${active.length} active`, waiting > 0 ? `${waiting} waiting on you` : '']
		.filter(Boolean)
		.join(' · ');
};

// What waits for the developer across every machine: the Voice OS tab opens on the oldest of it.
// Without its browser key the tab shows only its key card, so that comes first.
const describeOsMeta = (state: State, isKeyMissing: boolean): string => {
	if (isKeyMissing) {
		return 'Needs its key';
	}

	const waiting = listWaitingRefs(state).length;

	return waiting > 0
		? `${countOf(waiting, 'thing needs', 'things need')} you`
		: 'Nothing needs you';
};

export const Home = ({
	state,
	onPick,
	onStage,
	openVoice,
	askClaude,
	goSetup,
	goImport,
	markOnboarded,
}: HomeProps) => {
	const projects = useCrew<CrewProject[]>(LOCAL_MACHINE, { type: 'ls_projects' });
	const worktrees = useCrew<CrewWorktree[]>(LOCAL_MACHINE, { type: 'ls_worktrees' });
	const keys = useCrew<KeyStatusRow[]>(LOCAL_MACHINE, { type: 'keys_status' });
	// Decided once per visit: the first run makes a worktree, and must not be swapped for the
	// launcher under the developer while it does.
	const [decision, setDecision] = useState<OnboardingDecision | null>(null);
	const read = decideOnboarding(state.onboarded, decideFirstRun(projects.data, worktrees.data));

	useEffect(() => {
		if (decision || !read) {
			return;
		}

		setDecision(read);
		onStage?.(read.show !== null);

		if (read.markDone) {
			markOnboarded();
		}
	}, [decision, read]);

	if (!decision) {
		return <main className="launcher" aria-label="Home" aria-busy="true" />;
	}

	if (decision.show) {
		return (
			<FirstRun
				resume={decision.show.installing}
				openVoice={openVoice}
				askClaude={askClaude}
				goSetup={goSetup}
				goImport={goImport}
				markOnboarded={markOnboarded}
			/>
		);
	}

	return (
		<Launcher
			state={state}
			onPick={onPick}
			isOsKeyMissing={readOptionalKeyState(keys, 'genui').kind === 'missing'}
			setupMeta={
				projects.data && worktrees.data ? describeSetupMeta(projects.data, worktrees.data) : ' '
			}
		/>
	);
};

interface LauncherProps {
	state: State;
	onPick: (half: Half) => void;
	isOsKeyMissing: boolean;
	setupMeta: string;
}

const Launcher = ({ state, onPick, isOsKeyMissing, setupMeta }: LauncherProps) => {
	const last = readLastHalf();
	const chatRef = useRef<HTMLButtonElement | null>(null);
	const setupRef = useRef<HTMLButtonElement | null>(null);
	const osRef = useRef<HTMLButtonElement | null>(null);
	const [isAlwaysChat, setIsAlwaysChat] = useState(readAlwaysChat);

	useEffect(() => {
		(last === 'setup' ? setupRef : last === 'os' ? osRef : chatRef).current?.focus({
			preventScroll: true,
		});
	}, [last]);

	return (
		<main className="launcher" aria-label="Home">
			<div className="launch-inner">
				<div className="home-title">
					<div className="wordmark lm">crew</div>
					<p>What would you like to do?</p>
				</div>
				<div className="launch-choices">
					<button
						ref={chatRef}
						type="button"
						className={`launch-choice ${last === 'chat' ? 'last' : ''}`}
						onClick={() => onPick('chat')}
					>
						<svg
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							strokeWidth="1.5"
							aria-hidden="true"
						>
							<path d="M4 5.5h16a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H10l-4.5 3.5v-3.5H4a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1z" />
						</svg>
						<b>Chat</b>
						<span>
							Type to your sessions on every machine: tabs, groups, all of it on one page.
						</span>
						<small>{describeChatMeta(state)}</small>
					</button>
					<button
						ref={setupRef}
						type="button"
						className={`launch-choice ${last === 'setup' ? 'last' : ''}`}
						onClick={() => onPick('setup')}
					>
						<svg
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							strokeWidth="1.5"
							aria-hidden="true"
						>
							<circle cx="12" cy="12" r="3" />
							<path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1" />
						</svg>
						<b>Set up</b>
						<span>Repos, workstreams and machines, with Claude to help.</span>
						<small>{setupMeta}</small>
					</button>
					<button
						ref={osRef}
						type="button"
						className={`launch-choice ${last === 'os' ? 'last' : ''}`}
						onClick={() => onPick('os')}
					>
						<svg
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							strokeWidth="1.5"
							aria-hidden="true"
						>
							<rect x="3" y="5" width="13" height="14" rx="2" />
							<path d="M19 7v10M22 9v6" />
						</svg>
						<b>Voice OS</b>
						<span>
							Say or click what you want. One session large, its servers and tasks beside it.
						</span>
						<small>{describeOsMeta(state, isOsKeyMissing)}</small>
					</button>
				</div>
				<label className="launch-skip">
					<input
						type="checkbox"
						checked={isAlwaysChat}
						onChange={(event) => {
							writeAlwaysChat(event.target.checked);
							setIsAlwaysChat(event.target.checked);
						}}
					/>{' '}
					Always open Chat
				</label>
				<div className="launch-say">Enter opens the highlighted one</div>
			</div>
		</main>
	);
};
