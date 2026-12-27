// The Crew session before anything was said: what it is for, and sentences to start with; or, while
// Claude Code cannot run, how to get it there, since the first run can be passed without it.
import { LOCAL_MACHINE } from '../../../shared/machine-ref.js';
import { useCrew } from '../../crew/api.js';
import { FIRST_PROJECT_ASKS, listSuggestions } from '../../crew/suggestions.js';
import type { CrewProject } from '../../crew/types.js';
import { ClaudeCommands } from '../../first-run/ClaudeCommands.js';
import { describeClaudeStep } from '../../first-run/claude-step.js';
import { useClaudeStatus } from '../../first-run/use-claude-status.js';
import { useSetupInfo } from '../os-context.js';
import { AskCrewRows } from './AskCrewRows.js';

export const CrewHello = () => {
	const { isOn: isSettingUp } = useSetupInfo();
	const repos = useCrew<CrewProject[]>(LOCAL_MACHINE, { type: 'ls_projects' });
	const claude = useClaudeStatus();
	const step = describeClaudeStep(claude);

	if (claude && !step.isReady) {
		return (
			<div className="os-crew-hello">
				<p>
					<b>{step.title}.</b> {step.lead}
				</p>
				<ClaudeCommands status={claude} />
			</div>
		);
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
