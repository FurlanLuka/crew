// The first run's steps, pure: which one the first project is at, read from what crew holds and never
// from what anyone said, and what the row over the page says of it.
import type { ApiDevServer, ApiWorkstream } from '../../api/schema.js';
import { isServerFailing } from '../crew/derive.js';
import { hasInstallFailed } from '../crew/setup-checks.js';
import type { CrewProject, CrewSetupStatus } from '../crew/types.js';
import type { ClaudeState } from './claude-step.js';

export const SETUP_STEPS = [
	{ title: 'Get ready', does: 'Claude Code, and voice if you want it' },
	{ title: 'Add your first repo', does: 'Setup finds it and sets it up' },
	{ title: 'Dev server', does: 'If your repo has one, crew runs it' },
	{ title: 'Talk to Claude', does: 'In your project’s own session' },
] as const;

export type SetupStep = 'repo' | 'server' | 'talk';

export const STEP_INDEX = { repo: 1, server: 2, talk: 3 } as const satisfies Record<
	SetupStep,
	number
>;

export interface SetupFacts {
	// The first project's workstream; null until Crew made it.
	label: string | null;
	// crew's word on its installs; null: not read yet.
	status: CrewSetupStatus | null;
	// How many dev servers crew recorded for its repos; null: not read yet.
	serverCount: number | null;
	// The ones up now.
	servers: ApiDevServer[];
	claude: ClaudeState;
	isCrewWorking: boolean;
	// A question or a permission is open in Crew.
	isCrewAsking: boolean;
	// Going on without a dev server was pressed.
	isServerSkipped: boolean;
}

// The project being set up: this Mac's first workstream with a repo.
export const findFirstProject = (workstreams: ApiWorkstream[]): ApiWorkstream | null =>
	workstreams.find((each) => each.machine === null && !each.isChat && !each.isRepoless) ?? null;

export const countServers = (
	repos: CrewProject[] | null,
	status: CrewSetupStatus | null,
): number | null => {
	if (!repos || !status) {
		return null;
	}

	const names = status.projects.map((project) => project.project);

	return repos
		.filter((repo) => names.includes(repo.name))
		.reduce((sum, repo) => sum + (repo.dev_servers?.length ?? 0), 0);
};

const isInstallRunning = ({ running, projects }: CrewSetupStatus): boolean =>
	running ||
	projects.some((project) => project.state === 'starting' || project.state === 'running');

const isRepoReady = (status: CrewSetupStatus | null): boolean =>
	status !== null &&
	status.projects.length > 0 &&
	!isInstallRunning(status) &&
	!status.projects.some(hasInstallFailed);

const isUp = (server: ApiDevServer): boolean => server.state === 'running';

export const setupStepOf = (facts: SetupFacts): SetupStep => {
	if (!facts.label || !isRepoReady(facts.status)) {
		return 'repo';
	}

	if (facts.isServerSkipped) {
		return 'talk';
	}

	// Crew still talking would be left mid-sentence.
	const isSettled = !facts.isCrewWorking && !facts.isCrewAsking;

	return isSettled && facts.servers.some(isUp) && !facts.servers.some(isServerFailing)
		? 'talk'
		: 'server';
};

const describeRepoStep = ({ label, status, ...facts }: SetupFacts): string => {
	if (facts.claude === 'missing' && !facts.isCrewWorking) {
		return 'Get Claude Code ready first, as Setup says below';
	}

	if (facts.isCrewAsking) {
		return label
			? `${label} needs an answer first`
			: 'Answer Setup below. One repo is enough, a project can hold several';
	}

	if (label && status && !isInstallRunning(status) && status.projects.some(hasInstallFailed)) {
		return facts.isCrewWorking
			? `${label} did not install. Setup is on it`
			: `${label} did not install. Ask Setup to fix it`;
	}

	if (label) {
		return status && isInstallRunning(status)
			? `Setup is installing ${label}`
			: `Setup is working on ${label}`;
	}

	if (facts.isCrewWorking) {
		return 'Setup is on it. This moves on by itself';
	}

	return 'Tell Setup which repo to start with, or ask it to find them';
};

const describeServerStep = ({
	label,
	serverCount,
	servers,
	isCrewAsking,
	isCrewWorking,
}: SetupFacts): string => {
	if (isCrewAsking) {
		return `${label} needs an answer first`;
	}

	const down = servers.find(isServerFailing);

	if (down) {
		return isCrewWorking
			? `${down.name} stopped. Setup is on it`
			: `${down.name} stopped. Ask Setup to fix it, or open it anyway`;
	}

	if (servers.length > 0) {
		return servers.some(isUp) ? 'It runs. Setup is finishing up' : 'It is starting';
	}

	if (isCrewWorking || serverCount === null) {
		return 'Setup is looking for one';
	}

	return serverCount > 0
		? 'Found, not running. Ask Setup to start it, or open it anyway'
		: 'None found, which is fine. Continue without one, or tell Setup how it starts';
};

export const describeStep = (step: SetupStep, facts: SetupFacts): string => {
	switch (step) {
		case 'repo':
			return describeRepoStep(facts);
		case 'server':
			return describeServerStep(facts);
		case 'talk':
			return `${facts.label} is ready. Open it when you are`;
	}
};

const CLAUDE_SAYS: Record<ClaudeState, string> = {
	unknown: SETUP_STEPS[0].does,
	missing: 'Claude Code is not ready yet',
	installed: 'Claude Code is installed',
	ready: 'Claude Code is ready',
};

// What came of the steps behind, in the place of what each does.
export const describeBehind = (step: SetupStep, facts: SetupFacts): string[] => {
	const { label, servers, serverCount, claude } = facts;
	const up = servers.filter(isUp).map((server) => server.name);
	const said = [
		CLAUDE_SAYS[claude],
		`Added ${label}`,
		up.length > 0
			? `${up.join(', ')} ${up.length === 1 ? 'is' : 'are'} running`
			: serverCount === 0
				? 'None, which is fine'
				: 'Left for later',
	];

	return said.slice(0, STEP_INDEX[step]);
};

// What goes past the dev server step.
export const describeGoOn = ({ label, serverCount, servers }: SetupFacts): string =>
	serverCount || servers.length > 0 ? `Open ${label} anyway` : 'Continue without one';

// What may be said to press the row's button. Only words that name what it does: "go on" and "continue" are
// an answer to Crew.
export const listNextWords = (step: SetupStep, label: string): string[] => {
	const [project = label] = label.split('/');
	const names = [...new Set([label, project])].flatMap((name) => [name, `the ${name}`]);

	if (step === 'talk') {
		return [
			'open it',
			'open it up',
			...['open', 'open up', 'go to', 'take me to'].flatMap((verb) =>
				[...names, 'the project', 'the session'].map((what) => `${verb} ${what}`),
			),
		];
	}

	const open = names.map((name) => `open ${name}`);

	return [
		...open,
		...open.map((words) => `${words} anyway`),
		'open it anyway',
		'continue without one',
	];
};

// What a request opens with to mean the button in other words than its own: a sentence that only names the
// project is for Crew. "Can you" is part of the phrase: alone before one, it asks the session.
export const NEXT_SAID = ['', 'can you ', 'could you '].flatMap((ask) =>
	['open', 'go to', 'take me to'].map((verb) => `${ask}${verb}`),
);

// What else means the button, for the model to pick by: people call their project by other names. Null at the
// dev server step and whenever Crew works or asks, when such words are for it.
export const describeNextAsk = (
	step: SetupStep,
	{ label, isCrewWorking, isCrewAsking }: SetupFacts,
): string | null =>
	step === 'talk' && !isCrewWorking && !isCrewAsking
		? `asked to open or go to ${label}, just set up and ready, by any name for the project or its repo: “open the shop”, “take me to the shop”. Never its site, page or address in a browser or on another device, never a file or a part of it, a question, or an answer to Setup`
		: null;

export const describeDone = (label: string): string =>
	`You can now talk to Claude about ${label}. Press crew, at the top left, for your sessions.`;
