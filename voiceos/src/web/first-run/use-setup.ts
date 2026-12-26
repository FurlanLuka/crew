// The first project's setup on the real page: Crew does it in its own card, and this reads from crew how
// far it is, keeps Crew in play meanwhile, and ends it in the project's session.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ApiWorkstream } from '../../api/schema.js';
import type { ViewPane } from '../../shared/os-protocol.js';
import { LOCAL_MACHINE, SETUP_REF } from '../../shared/machine-ref.js';
import { useCrew } from '../crew/api.js';
import type { CrewProject, CrewSetupStatus } from '../crew/types.js';
import { activateRequest } from '../os/adapt.js';
import { drafts, fillBox } from '../os/composer.js';
import { type SetupInfo, useOsActions, useOverview } from '../os/os-context.js';
import { ROOT } from '../os/tools/registry.js';
import { screenOfPane } from '../os/tools/screens.js';
import { openByRefActionOf } from '../os/tools/session-tools.js';
import { useRootChip } from '../os/use-root-chip.js';
import { useResource } from '../os/use-os.js';
import { useDictation, useSessionClient } from '../os/workspace/use-workspace.js';
import { describeClaudeStep } from './claude-step.js';
import type { SetupRowProps } from './SetupRow.js';
import {
	describeDone,
	describeGoOn,
	describeStep,
	FIRST_ASK,
	isSendNext,
	type SetupFacts,
	type SetupStep,
	setupStepOf,
	STEP_INDEX,
} from './steps.js';
import { useClaudeStatus } from './use-claude-status.js';
import { type FirstRun, keepFirstRun } from './use-first-run.js';

const POLL_MS = 4_000;
// Asked again until the session shows: a click on what the card showed a moment before is refused.
const OPEN_AGAIN_MS = 2_000;

interface Target {
	ref: string;
	label: string;
}

interface UseSetupParams {
	firstRun: FirstRun;
	main: ViewPane | undefined;
}

export interface Setup {
	// What the cards read of it.
	info: SetupInfo;
	row: SetupRowProps | null;
	isSendNext: boolean;
}

// The project being set up: this Mac's first workstream with a repo.
const findFirst = (workstreams: ApiWorkstream[]): ApiWorkstream | null =>
	workstreams.find((each) => each.machine === null && !each.isChat && !each.isRepoless) ?? null;

const shownRefOf = (main: ViewPane | undefined): string | null => {
	const screen = main ? screenOfPane(main) : null;

	return screen?.kind === 'session' ? screen.ref : null;
};

// Whether Crew was spoken to: at all, or, for a setup begun here (again), since it began.
const useHasAsked = ({ isOn, hasBegunHere }: { isOn: boolean; hasBegunHere: boolean }) => {
	const conversation = useResource(isOn ? { kind: 'session', ref: SETUP_REF } : null);
	const items = conversation?.data?.stream.items;
	const last = items ? (items.findLast((item) => item.kind !== 'notice')?.id ?? null) : undefined;
	const lastBefore = useRef<string | null | undefined>(undefined);

	if (!isOn) {
		lastBefore.current = undefined;
	} else if (lastBefore.current === undefined && last !== undefined) {
		lastBefore.current = hasBegunHere ? last : null;
	}

	return last === undefined ? null : last !== lastBefore.current;
};

interface UseFactsParams {
	isOn: boolean;
	hasBegunHere: boolean;
	isServerSkipped: boolean;
}

const useFacts = ({ isOn, hasBegunHere, isServerSkipped }: UseFactsParams) => {
	const { workstreams, sessions } = useOverview();
	const first = findFirst(workstreams);
	const crew = sessions.find((session) => session.ref === SETUP_REF);
	const hasAsked = useHasAsked({ isOn, hasBegunHere });
	const claude = useClaudeStatus(isOn);
	const status = useCrew<CrewSetupStatus>(
		LOCAL_MACHINE,
		isOn && first ? { type: 'setup_status', ref: first.ref } : null,
		{ pollMs: POLL_MS },
	);
	const repos = useCrew<CrewProject[]>(
		LOCAL_MACHINE,
		isOn && first ? { type: 'ls_projects' } : null,
		{ pollMs: POLL_MS },
	);
	const names = (status.data?.projects ?? []).map((project) => project.project);
	const facts: SetupFacts = {
		label: first?.label ?? null,
		status: status.data,
		serverCount: repos.data
			? repos.data
					.filter((repo) => names.includes(repo.name))
					.reduce((sum, repo) => sum + (repo.dev_servers?.length ?? 0), 0)
			: null,
		servers: first?.servers ?? [],
		isClaudeMissing: claude !== null && !describeClaudeStep(claude).isReady,
		isCrewWorking: crew?.status === 'running' || crew?.status === 'starting',
		isCrewAsking: (crew?.askCount ?? 0) > 0,
		hasAsked,
		isServerSkipped,
	};

	return { first, facts };
};

// The first sentence, waiting in Crew's box until something was said: put there once, never over words
// already typed.
const useFirstAsk = (isWanted: boolean): void => {
	const { isSmall } = useOsActions();
	const hasFilled = useRef(false);

	useEffect(() => {
		if (!isWanted) {
			hasFilled.current = false;
		} else if (!hasFilled.current) {
			hasFilled.current = true;

			if (!drafts.get(SETUP_REF)?.trim()) {
				// A phone's keyboard would cover what the row says.
				fillBox(SETUP_REF, FIRST_ASK, !isSmall);
			}
		}
	}, [isWanted, isSmall]);
};

// Opens the project's session from whatever is in play, once no dictation would lose its words.
const useOpenTarget = (target: Target | null, main: ViewPane | undefined): void => {
	const workspace = useSessionClient();
	const { act } = useOsActions();
	const isDictating = useDictation() !== null;
	const ref = target?.ref ?? null;
	const isShown = ref !== null && shownRefOf(main) === ref;
	const isWaiting = ref !== null && !isShown && !isDictating;
	const [tries, setTries] = useState(0);
	const mainId = main?.id;
	const resultId = main?.resultId;

	useEffect(() => {
		if (ref) {
			void act(activateRequest(ref));
		}
	}, [ref, act]);

	useEffect(() => {
		if (!isWaiting || !mainId || !resultId) {
			return;
		}

		workspace.runAction(mainId, resultId, openByRefActionOf(ref), { ref });
		const timer = setTimeout(() => setTries((count) => count + 1), OPEN_AGAIN_MS);

		return () => clearTimeout(timer);
	}, [isWaiting, ref, mainId, resultId, workspace, tries]);
};

export const useSetup = ({ firstRun, main }: UseSetupParams): Setup => {
	const isOn = firstRun.phase === 'underway';
	const { run: runRoot } = useRootChip();
	const isDictating = useDictation() !== null;
	const [isServerSkipped, setIsServerSkipped] = useState(false);
	// Once it is time to talk it never steps back: a server that stops then is the session's.
	const [target, setTarget] = useState<Target | null>(null);
	const [ready, setReady] = useState<Target | null>(null);
	const { facts, first } = useFacts({
		isOn,
		hasBegunHere: firstRun.hasBegunHere,
		isServerSkipped,
	});
	const step: SetupStep = target ? 'talk' : setupStepOf(facts);
	const { leave } = firstRun;
	const shownRef = shownRefOf(main);

	useFirstAsk(isOn && facts.label === null && facts.hasAsked === false);
	useOpenTarget(isOn ? target : null, main);

	useEffect(() => {
		if (!isOn) {
			setTarget(null);
			setIsServerSkipped(false);
		} else if (step === 'talk' && !target && first) {
			setReady(null);
			setTarget({ ref: first.ref, label: first.label });
		}
	}, [isOn, step, target, first]);

	// Crew is what the setup runs in: another card in play gives way to it, a dictation in it excepted.
	const isAway = isOn && !target && main !== undefined && shownRef !== SETUP_REF && !isDictating;

	useEffect(() => {
		if (isAway) {
			runRoot(ROOT.crew);
		}
	}, [isAway, runRoot]);

	// Installed while the setup waits for it: Crew, which had found none, starts.
	const wasMissing = useRef(false);

	useEffect(() => {
		if (isOn && !facts.isClaudeMissing && wasMissing.current) {
			keepFirstRun('first-run');
		}

		wasMissing.current = isOn && facts.isClaudeMissing;
	}, [isOn, facts.isClaudeMissing]);

	// Over only once its session is on screen: a page closed before that goes on where it was.
	useEffect(() => {
		if (isOn && target && shownRef === target.ref) {
			setReady(target);
			leave();
		}
	}, [isOn, target, shownRef, leave]);

	useEffect(() => {
		if (ready && !isOn && main && shownRef !== ready.ref) {
			setReady(null);
		}
	}, [ready, isOn, main, shownRef]);

	const readyRef = isOn ? null : (ready?.ref ?? null);
	const info = useMemo((): SetupInfo => ({ isOn, readyRef }), [isOn, readyRef]);

	if (!isOn) {
		return {
			info,
			isSendNext: false,
			row: ready && {
				at: null,
				now: describeDone(ready.label),
				end: { label: 'Close', press: () => setReady(null) },
			},
		};
	}

	return {
		info,
		isSendNext: isSendNext(facts),
		row: {
			at: STEP_INDEX[step],
			now: describeStep(step, facts),
			next:
				step === 'server'
					? { label: describeGoOn(facts), press: () => setIsServerSkipped(true) }
					: undefined,
			end: {
				label: 'Skip setup',
				press: () => {
					leave();
					runRoot(ROOT.home);
				},
			},
		},
	};
};
