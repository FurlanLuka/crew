// The saved tools beside a session: each run starts as its own task in the workstream.
import { toolRunRequest } from './adapt.js';
import { useOsActions } from './os-context.js';
import { SideFrame } from './SideFrame.js';
import { usePending } from './use-pending.js';
import { useResource } from './use-os.js';

export const ToolsCard = ({ workstream }: { workstream: string }) => {
	const entry = useResource({ kind: 'tools' });
	const { act } = useOsActions();
	const pending = usePending();
	const tools = entry?.data?.tools ?? [];

	return (
		<SideFrame label="Tools" title="Tools" sub="Each run starts as its own task">
			{entry?.data && tools.length === 0 && (
				<div className="os-item c-dim">No saved tools. Save one with crew tool add.</div>
			)}
			{tools.map((tool) => (
				<div key={tool.id} className="os-item">
					<div className="os-row">
						<b className="os-grow">{tool.name}</b>
						<button
							type="button"
							className="btn sm"
							disabled={pending.isPending(tool.id)}
							onClick={() =>
								void pending.run(tool.id, () =>
									act(toolRunRequest(tool.id, workstream), `${tool.name} started as a task`),
								)
							}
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
