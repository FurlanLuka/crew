// A machine with no workstream yet, after the first run was skipped (or everything was removed):
// the three ways to start, here instead of the first run.
import type { SetupContext } from '../crew/common.js';

export const EmptyBoard = ({ ctx }: { ctx: SetupContext }) => (
	<section className="empty-board" aria-label="Nothing set up yet">
		<div className="empty-way">
			<b>New workstream</b>
			<span>Pick the repos one line of work needs, or a folder to work in.</span>
			<button
				type="button"
				className="btn primary sm"
				onClick={() => ctx.go({ page: 'workstream-new' })}
			>
				New workstream
			</button>
		</div>
		<div className="empty-way">
			<b>Import</b>
			<span>Everything from another machine's crew export.</span>
			<button type="button" className="btn sm" onClick={() => ctx.go({ page: 'import' })}>
				Import…
			</button>
		</div>
		<div className="empty-way">
			<b>Ask Claude</b>
			<span>"Set up store-front and store-api together." It reads the repos and records them.</span>
			<button type="button" className="btn sm" onClick={() => ctx.go({ page: 'chat' })}>
				Open the chat
			</button>
		</div>
	</section>
);
