// The saved tools beside a session: each run starts as its own task in the workstream.
import type { ToolViewProps } from '@furlanluka/gen-ui-react/define-tool';
import { useEffect } from 'react';
import { usePane } from './os-context.js';
import { SideFrame } from './SideFrame.js';
import type { ToolsPaneData } from './tools/side-tools.js';
import { useResource } from './use-os.js';
import { useTurnGuard } from './use-turn-guard.js';

export const ToolsCard = ({
	data: loaded,
	report,
}: ToolViewProps<ToolsPaneData, { workstream: string }>) => {
	const entry = useResource({ kind: 'tools' });
	const { run } = usePane();
	const guard = useTurnGuard();
	const live = entry?.data;
	const tools = live?.tools ?? loaded.tools;

	useEffect(() => {
		if (live) {
			report({ tools: live.tools });
		}
	}, [live, report]);

	return (
		<SideFrame label="Tools" title="Tools" sub="Each run starts as its own task">
			{tools.length === 0 && (
				<div className="os-item c-dim">No saved tools. Save one with crew tool add.</div>
			)}
			{tools.map((tool) => (
				<div key={tool.id} className="os-item">
					<div className="os-row">
						<b className="os-grow">{tool.name}</b>
						<button
							type="button"
							className="btn sm"
							disabled={guard.isHeld(tool.id)}
							onClick={() => guard.hold(tool.id, () => run(`run:${tool.id}`))}
						>
							Run
						</button>
					</div>
					<small className="c-dim os-clip">{tool.prompt}</small>
				</div>
			))}
		</SideFrame>
	);
};
