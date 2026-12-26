// The saved tools beside a session: run one in the main session or as its own task, add, edit or delete
// one.
import type { ToolViewProps } from './workspace/define-tool.js';
import { useEffect, useState } from 'react';
import { usePane } from './os-context.js';
import { SideFrame } from './SideFrame.js';
import { ToolForm } from './ToolForm.js';
import type { ToolsPaneData } from './tools/side-tools.js';
import { useResource } from './use-os.js';
import { useTurnGuard } from './use-turn-guard.js';

const NEW = 'new';

export const ToolsCard = ({
	data: loaded,
	report,
}: ToolViewProps<ToolsPaneData, { workstream: string }>) => {
	const entry = useResource({ kind: 'tools' });
	const { run } = usePane();
	const guard = useTurnGuard();
	// The tool being edited, or NEW.
	const [editing, setEditing] = useState<string | null>(null);
	const live = entry?.data;
	const { label } = loaded;
	const tools = live?.tools ?? loaded.tools;
	const closeForm = () => setEditing(null);

	useEffect(() => {
		if (live) {
			report({ label, tools: live.tools });
		}
	}, [live, label, report]);

	return (
		<SideFrame label="Tools">
			{tools.length === 0 && editing !== NEW && (
				<div className="os-item c-dim">
					No saved tools yet. A tool is a prompt you use often, kept under a name.
				</div>
			)}
			{tools.map((tool) =>
				editing === tool.id ? (
					<ToolForm key={tool.id} tool={tool} onClose={closeForm} />
				) : (
					<div key={tool.id} className="os-item">
						<div className="os-row">
							<b className="os-grow">{tool.name}</b>
							<button
								type="button"
								className="btn sm ghost"
								aria-label={`Edit ${tool.name}`}
								onClick={() => setEditing(tool.id)}
							>
								Edit
							</button>
							<button
								type="button"
								className="btn sm ghost"
								aria-label={`Delete ${tool.name}`}
								onClick={() => run(`remove:${tool.id}`)}
							>
								Delete
							</button>
						</div>
						<small className="c-dim os-clip">{tool.prompt}</small>
						<div className="os-btns">
							<button
								type="button"
								className="btn sm"
								disabled={guard.isHeld(tool.id)}
								onClick={() => guard.hold(tool.id, () => run(`run_main:${tool.id}`))}
							>
								Run in the main session
							</button>
							<button
								type="button"
								className="btn sm"
								disabled={guard.isHeld(tool.id)}
								onClick={() => guard.hold(tool.id, () => run(`run:${tool.id}`))}
							>
								Run as a task
							</button>
						</div>
					</div>
				),
			)}
			{editing === NEW ? (
				<ToolForm tool={null} onClose={closeForm} />
			) : (
				<div className="os-btns">
					<button
						type="button"
						className={`btn sm ${tools.length === 0 ? 'primary' : ''}`}
						onClick={() => setEditing(NEW)}
					>
						Add a tool
					</button>
				</div>
			)}
		</SideFrame>
	);
};
