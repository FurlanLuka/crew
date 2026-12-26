// The first run's steps, pure: which one the first project is at, read from what crew holds and never
// from what anyone said, and what the row over the page says of it.
import type { ApiDevServer, ApiWorkstream } from '../../api/schema.js';
import type { CrewProject, CrewSetupStatus } from '../crew/types.js';

export const SETUP_STEPS = [
	{ title: 'Get ready', does: 'Claude Code, and voice if you want it' },
	{ title: 'Add your first repo', does: 'Crew finds it and sets it up' },
	{ title: 'Dev server', does: 'If your repo has one, crew runs it' },
	{ title: 'Talk to Claude', does: 'In your project’s own session' },
] as const;

export const FIRST_ASK = 'Find the repos on this Mac and help me set up the first one';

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
	// Claude Code said it is not installed or not signed in.
	isClaudeMissing: boolean;
	isCrewWorking: boolean;
	// A question or a permission is open in Crew.
	isCrewAsking: boolean;
	// Something was said in Crew since the setup began; null: not read yet.
	hasAsked: boolean | null;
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

// A dev server that did not come up is the next step's to show: the repo itself is there.
const hasInstallFailed = ({ projects }: CrewSetupStatus): boolean =>
	projects.some((project) =>
		project.issues.length > 0
			? project.issues.some((issue) => issue.stage !== 'smoke')
			: project.state === 'interrupted',
	);

const isRepoReady = (status: CrewSetupStatus | null): boolean =>
	status !== null &&
	status.projects.length > 0 &&
	!isInstallRunning(status) &&
	!hasInstallFailed(status);

const isUp = (server: ApiDevServer): boolean => server.state === 'running';

const isDown = (server: ApiDevServer): boolean =>
	server.state === 'died' || server.state === 'not listening';

export const setupStepOf = (facts: SetupFacts): SetupStep => {
	if (!facts.label || !isRepoReady(facts.status)) {
		return 'repo';
	}

	if (facts.isServerSkipped) {
		return 'talk';
	}

	// Crew still talking would be left mid-sentence.
	const isSettled = !facts.isCrewWorking && !facts.isCrewAsking;

	return isSettled && facts.servers.some(isUp) && !facts.servers.some(isDown) ? 'talk' : 'server';
};

const describeRepoStep = ({ label, status, ...facts }: SetupFacts): string => {
	if (facts.isClaudeMissing && !facts.isCrewWorking) {
		return 'Get Claude Code ready first, as Crew says below';
	}

	if (facts.isCrewAsking) {
		return label
			? `${label} needs an answer first`
			: 'Answer Crew below. One repo is enough, a project can hold several';
	}

	if (label && status && !isInstallRunning(status) && hasInstallFailed(status)) {
		return facts.isCrewWorking
			? `${label} did not install. Crew is on it`
			: `${label} did not install. Ask Crew to fix it`;
	}

	if (label) {
		return status && isInstallRunning(status)
			? `Crew is installing ${label}`
			: `Crew is setting up ${label}`;
	}

	if (facts.isCrewWorking) {
		return 'Crew is on it. This moves on by itself';
	}

	if (facts.hasAsked === null) {
		return SETUP_STEPS[STEP_INDEX.repo].does;
	}

	return facts.hasAsked ? 'Tell Crew which repo to start with' : 'Send what is in the box to Crew';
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

	const down = servers.find(isDown);

	if (down) {
		return isCrewWorking
			? `${down.name} stopped. Crew is on it`
			: `${down.name} stopped. Ask Crew to fix it, or go on`;
	}

	if (servers.length > 0) {
		return servers.some(isUp) ? 'It runs. Crew is finishing up' : 'It is starting';
	}

	if (isCrewWorking || serverCount === null) {
		return 'Crew is looking for one';
	}

	return serverCount > 0
		? 'Found, not running. Ask Crew to start it, or go on'
		: 'None found, which is fine. Continue, and to add one later tell Crew how it starts';
};

export const describeStep = (step: SetupStep, facts: SetupFacts): string => {
	switch (step) {
		case 'repo':
			return describeRepoStep(facts);
		case 'server':
			return describeServerStep(facts);
		case 'talk':
			return `Opening ${facts.label}`;
	}
};

// Crew's box holds the first sentence and Crew can take it: its Send is what to press.
export const isSendNext = ({
	label,
	isClaudeMissing,
	isCrewWorking,
	isCrewAsking,
	hasAsked,
}: SetupFacts): boolean =>
	label === null && hasAsked === false && !isClaudeMissing && !isCrewWorking && !isCrewAsking;

// What goes past the dev server step.
export const describeGoOn = ({ serverCount, servers }: SetupFacts): string =>
	serverCount || servers.length > 0 ? 'Go on' : 'Continue without one';

export const describeDone = (label: string): string =>
	`You can now talk to Claude about ${label}. Press crew, at the top left, for home.`;
