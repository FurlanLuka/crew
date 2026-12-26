// The Crew session before anything was said: what it is for, and sentences to start with.
import { LOCAL_MACHINE } from '../../../shared/machine-ref.js';
import { useCrew } from '../../crew/api.js';
import { listSuggestions } from '../../crew/suggestions.js';
import type { CrewProject } from '../../crew/types.js';
import { AskCrewRows } from './AskCrewRows.js';

export const CrewHello = () => {
	const repos = useCrew<CrewProject[]>(LOCAL_MACHINE, { type: 'ls_projects' });

	return (
		<div className="os-crew-hello">
			<p>
				I set up your repos, workstreams, dev servers and machines, and keep them running. Say what
				you need in your own words. I ask before I remove anything.
			</p>
			{repos.reply && (
				<AskCrewRows
					head="You could say"
					asks={listSuggestions((repos.data ?? []).map((repo) => repo.name))}
				/>
			)}
		</div>
	);
};
