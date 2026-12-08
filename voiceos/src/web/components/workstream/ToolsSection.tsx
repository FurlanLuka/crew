// The workstream's tools: one button per saved prompt. A click opens where it runs — here, in the main
// session, or in a new task — on the place it ran last, so Enter repeats it. + adds one; the chooser's
// Edit changes or deletes it.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ToolInfo, ToolWhere } from '../../../shared/tasks.js';
import { useClickOutside } from '../../menu-keys.js';
import type { Dispatch } from '../../types.js';
import { readToolWhere } from '../../workstream.js';
import { AddToolSheet } from './AddToolSheet.js';

interface ToolsSectionProps {
	tools: ToolInfo[];
	workstream: string;
	dispatch: Dispatch;
}

const WHERE: { where: ToolWhere; label: string; hint?: string }[] = [
	{ where: 'main', label: 'Here, in the main session' },
	{ where: 'task', label: 'In a new task', hint: 'An agent in its own scratch copy' },
];

interface ChooserProps {
	tool: ToolInfo;
	workstream: string;
	dispatch: Dispatch;
	onEdit: () => void;
	onClose: () => void;
}

export const ToolChooser = ({ tool, workstream, dispatch, onEdit, onClose }: ChooserProps) => {
	const [where, setWhere] = useState<ToolWhere>(readToolWhere(tool));
	const formRef = useRef<HTMLFormElement | null>(null);

	// The picked place has the focus as it opens, so Enter runs it there again.
	useEffect(() => {
		formRef.current?.querySelector<HTMLInputElement>('input:checked')?.focus();
	}, []);

	return (
		<form
			ref={formRef}
			className="ws-chooser"
			aria-label={`Run ${tool.name}`}
			onSubmit={(event) => {
				event.preventDefault();
				dispatch({ type: 'tool_run', toolId: tool.id, where, workstream });
				onClose();
			}}
			onKeyDown={(event) => {
				if (event.key === 'Escape') {
					event.preventDefault();
					onClose();
				}
			}}
		>
			<p className="ws-quiet">Run {tool.name}</p>
			{WHERE.map((option) => (
				<label key={option.where} className={`ws-opt ${where === option.where ? 'sel' : ''}`}>
					<input
						type="radio"
						name="where"
						checked={where === option.where}
						onChange={() => setWhere(option.where)}
					/>
					<span>
						{option.label}
						{option.hint && <small>{option.hint}</small>}
					</span>
				</label>
			))}
			<div className="ws-chooser-actions">
				<button type="button" className="btn sm ghost" onClick={onEdit}>
					Edit tool
				</button>
				<button type="submit" className="btn sm primary">
					Run
				</button>
			</div>
		</form>
	);
};

export const ToolsSection = ({ tools, workstream, dispatch }: ToolsSectionProps) => {
	const [openId, setOpenId] = useState<string | null>(null);
	// The sheet: a new tool (null tool), or the one being edited.
	const [sheet, setSheet] = useState<{ tool?: ToolInfo } | null>(null);
	const open = tools.find((tool) => tool.id === openId);
	// The section, not the chooser: a click on another tool switches to it instead of closing first.
	const sectionRef = useRef<HTMLElement | null>(null);
	const close = useCallback(() => setOpenId(null), []);

	useClickOutside(Boolean(open), sectionRef, close);

	return (
		<section ref={sectionRef} className="ws-sec" aria-label="Tools">
			<h3>
				Tools
				<button
					type="button"
					className="ws-ib"
					aria-label="Add a tool"
					onClick={() => setSheet({})}
				>
					+
				</button>
			</h3>
			{tools.length === 0 ? (
				<>
					<p className="ws-hint">A tool is a prompt you saved on a button.</p>
					<div className="ws-tools">
						<button type="button" className="ws-tool first" onClick={() => setSheet({})}>
							Add your first tool
						</button>
					</div>
				</>
			) : (
				<div className="ws-tools">
					{tools.map((tool) => (
						<button
							key={tool.id}
							type="button"
							className={`ws-tool ${tool.id === openId ? 'on' : ''}`}
							title={tool.prompt}
							aria-expanded={tool.id === openId}
							onClick={() => setOpenId(tool.id === openId ? null : tool.id)}
						>
							{tool.name}
						</button>
					))}
				</div>
			)}
			{open && (
				<ToolChooser
					key={open.id}
					tool={open}
					workstream={workstream}
					dispatch={dispatch}
					onEdit={() => {
						setOpenId(null);
						setSheet({ tool: open });
					}}
					onClose={close}
				/>
			)}
			{sheet && (
				<AddToolSheet
					dispatch={dispatch}
					{...(sheet.tool ? { tool: sheet.tool } : {})}
					onClose={() => setSheet(null)}
				/>
			)}
		</section>
	);
};
