// Moving to another machine: what an export carries, and the way to its two pages.
import type { SetupContext } from '../../crew/common.js';

export const MoveSection = ({ ctx }: { ctx: SetupContext }) => (
	<div className="cfg-sec">
		<div className="cfg-h">
			<span className="label">Move to another machine</span>
		</div>
		<p className="fail-why">
			An export holds repos (by their git remote) and the projects they are in. Checkouts, ports and
			the values set per workstream stay here.
		</p>
		<div className="row-actions">
			<button type="button" className="btn" onClick={() => ctx.go({ page: 'export' })}>
				Export…
			</button>
			<button type="button" className="btn" onClick={() => ctx.go({ page: 'import' })}>
				Import…
			</button>
		</div>
	</div>
);
