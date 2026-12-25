// What ran beside a session: its sub-agents' transcripts and other sessions' asks of it, a list, or
// one open with its steps and report (a sub-agent's last words, or the copy's answer).
import type { ToolViewProps } from './workspace/define-tool.js';
import { useEffect } from 'react';
import { Markdown } from '../components/Markdown.js';
import { StreamLine } from '../components/StreamLine.js';
import { splitRunReport } from '../derive.js';
import { useOverview, usePane } from './os-context.js';
import { findRun, listRuns } from './runs.js';
import { SideFrame } from './SideFrame.js';
import type { RunsPaneData } from './tools/side-tools.js';
import { useResource } from './use-os.js';

// fields.other: another session's runs (an exchange the one on screen started): no list to go back to.
export const RunsCard = ({
	data,
	fields,
	report,
}: ToolViewProps<RunsPaneData, { ref: string; id?: string; other?: boolean; from?: 'agents' }>) => {
	const sessionRef = fields.ref;
	const id = fields.id ?? null;
	const isOther = fields.other === true;
	const isFromAgents = fields.from === 'agents';
	const { sessions } = useOverview();
	const sessionLabel = sessions.find((each) => each.ref === sessionRef)?.label ?? sessionRef;
	const entry = useResource({ kind: 'runs', ref: sessionRef });
	const { run: runAction } = usePane();
	const runs = entry?.data ? listRuns(entry.data) : data.runs;

	useEffect(() => {
		if (entry?.data) {
			report({ runs: listRuns(entry.data) });
		}
	}, [entry?.data, report]);
	const open = id ? findRun(runs, id) : undefined;

	if (open) {
		const { lines, report } = splitRunReport(open, open.isRunning);
		const answer = open.kind === 'peer' ? open.answer : report;

		return (
			<SideFrame
				label="Transcript"
				isWide
				{...(isOther
					? {}
					: {
							back: {
								label: isFromAgents ? 'Running agents' : 'Sub-agents',
								go: () => runAction('list'),
							},
						})}
				title={
					<>
						{open.title} <span className={`dot ${open.isRunning ? 'running' : 'good'}`} />
					</>
				}
				sub={
					isOther
						? `${sessionRef} · ${open.sub}`
						: isFromAgents
							? `${sessionLabel} · ${open.sub}`
							: open.sub
				}
				foot={
					isFromAgents && (
						<button type="button" className="btn sm" onClick={() => runAction('session')}>
							Open its session
						</button>
					)
				}
			>
				<div className="session-stream os-run-stream">
					{lines.length === 0 && !answer && <div className="c-dim">No steps yet.</div>}
					{(open.kind === 'peer' ? open.items : lines).map((item) => (
						<StreamLine key={item.id} item={item} />
					))}
					{answer && (
						<section className="sd-report" aria-label="report">
							<span className="sd-kicker">{open.kind === 'peer' ? 'answer' : 'report'}</span>
							<Markdown text={answer} />
						</section>
					)}
				</div>
			</SideFrame>
		);
	}

	// Another session's exchange whose steps it no longer keeps: never this session's own list.
	if (isOther) {
		return (
			<SideFrame label="Transcript" title="Not found" sub={sessionRef}>
				<div className="os-item c-dim">
					{entry?.data ? `${sessionRef} no longer keeps that exchange's steps.` : 'Loading…'}
				</div>
			</SideFrame>
		);
	}

	return (
		<SideFrame
			label="Sub-agents"
			title="Sub-agents and asks"
			sub="What ran beside this session · open one for its steps"
		>
			{!entry?.data && <div className="os-item c-dim">Loading…</div>}
			{entry?.data && runs.length === 0 && (
				<div className="os-item c-dim">Nothing ran beside it yet.</div>
			)}
			{runs.map((run) => (
				<button
					key={run.id}
					type="button"
					className="os-row-btn"
					onClick={() => runAction(`open:${run.id}`)}
				>
					<span className={`dot ${run.isRunning ? 'running' : 'good'}`} />
					<span className="os-row-text">
						<b>{run.title}</b>
						<small className="os-mono">{run.sub}</small>
					</span>
					<span className="c-dim">›</span>
				</button>
			))}
		</SideFrame>
	);
};
