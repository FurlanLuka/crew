// The Crew session before anything was said: what it is for, and sentences to start with; or, while
// Claude Code cannot run, how to get it there, since the first run can be passed without it.
import type { ApiClaudeStatus } from '../../../api/schema.js';
import { LOCAL_MACHINE } from '../../../shared/machine-ref.js';
import { useCrew } from '../../crew/api.js';
import { FIRST_PROJECT_ASKS, listSuggestions } from '../../crew/suggestions.js';
import type { CrewProject } from '../../crew/types.js';
import { ClaudeCommands } from '../../first-run/ClaudeCommands.js';
import { claudeStateOf, describeClaudeStep } from '../../first-run/claude-step.js';
import { useClaudeStatus } from '../../first-run/use-claude-status.js';
import { useSetupInfo } from '../os-context.js';
import { AskCrewRows } from './AskCrewRows.js';

// How to get Claude Code ready; nothing while it is, or was not read yet.
const ClaudeFirst = ({ status }: { status: ApiClaudeStatus | null }) => {
	const step = describeClaudeStep(status);

	return status && !step.isReady ? (
		<div className="os-crew-hello">
			<p>
				<b>{step.title}.</b> {step.lead}
			</p>
			<ClaudeCommands status={status} />
		</div>
	) : null;
};

// The same under a conversation Crew already has, while a first project is set up: its row points here.
export const SetupClaude = () => {
	const { isOn } = useSetupInfo();

	const status = useClaudeStatus(isOn);

	return isOn ? <ClaudeFirst status={status} /> : null;
};

export const CrewHello = () => {
	const { isOn: isSettingUp } = useSetupInfo();
	const repos = useCrew<CrewProject[]>(LOCAL_MACHINE, { type: 'ls_projects' });
	const claude = useClaudeStatus();

	if (claudeStateOf(claude) === 'missing') {
		return <ClaudeFirst status={claude} />;
	}

	return (
		<div className="os-crew-hello">
			<p>
				I set up your repos, workstreams, dev servers and machines, and keep them running. Say what
				you need in your own words. I ask before I remove anything.
			</p>
			{(isSettingUp || repos.reply) && (
				<AskCrewRows
					isSending
					head="You could say"
					asks={
						isSettingUp
							? FIRST_PROJECT_ASKS
							: listSuggestions((repos.data ?? []).map((repo) => repo.name))
					}
				/>
			)}
		</div>
	);
};
