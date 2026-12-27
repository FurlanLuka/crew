// The workstream's dev servers beside its session: each with its logs and link, Start, Restart,
// Stop, and Fix for one that failed (the workstream's session gets crew's fix prompt). Every button
// is one of the pane's actions; the list follows the servers live and reports them.
import { machineOf } from '../../shared/machine-ref.js';
import { isServerFailing } from '../crew/derive.js';
import { opensHere } from '../opens-here.js';
import type { ToolViewProps } from './workspace/define-tool.js';
import { useMemo } from 'react';
import { areServersRunning } from './look.js';
import { usePane } from './os-context.js';
import { SideFrame } from './SideFrame.js';
import type { ServersPaneData } from './tools/side-tools.js';
import { useResource } from './use-os.js';
import { useLiveReport } from './use-live-report.js';

export const ServersCard = ({
	data: loaded,
	fields,
	report,
}: ToolViewProps<ServersPaneData, { workstream: string }>) => {
	const { run } = usePane();
	const entry = useResource({ kind: 'servers', workstream: fields.workstream });
	const { label } = loaded;
	const isRemote = machineOf(fields.workstream) !== null;
	const fresh = useMemo(
		() => (entry?.data ? { label, servers: entry.data } : null),
		[label, entry?.data],
	);
	const live = fresh?.servers ?? loaded.servers;
	const servers = live.servers;
	const isBusy = live.isStarting;

	useLiveReport(fresh, report);

	return (
		<SideFrame label="Dev servers">
			{entry?.status === 'error' && <div className="os-item c-crit">{entry.message}</div>}
			{!areServersRunning(live) && (
				<div className="os-item">
					<span className="c-dim">{isBusy ? 'Starting…' : 'Not running.'}</span>
					<div className="os-btns">
						<button
							type="button"
							className="btn sm primary"
							disabled={isBusy}
							onClick={() => run('start')}
						>
							Start
						</button>
					</div>
				</div>
			)}
			{servers.map((server) => (
				<div
					key={server.name}
					className={`os-item ${isServerFailing(server) ? 'bad' : ''}`}
					data-server={server.name}
				>
					<div className="os-row">
						<span
							className={`dot ${isServerFailing(server) ? 'needs' : server.state === 'starting' ? 'running' : 'good'}`}
						/>
						<b className="os-grow">{server.name}</b>
						{isServerFailing(server) && <span className="c-crit">{server.state}</span>}
						<button
							type="button"
							className="os-icon-btn sm"
							aria-label={`${server.name} logs`}
							title="Logs"
							onClick={() => run(`logs:${server.name}`)}
						>
							<svg viewBox="0 0 16 16" aria-hidden="true">
								<path d="M3 4h10M3 8h10M3 12h6" />
							</svg>
						</button>
						{server.url && opensHere({ url: server.url, isRemote, page: location }) && (
							<a
								className="os-icon-btn sm"
								href={server.url}
								target="_blank"
								rel="noopener noreferrer"
								title={`Open ${server.name} (${server.url})`}
							>
								<span className="sr-only">Open {server.name}</span>
								<svg viewBox="0 0 16 16" aria-hidden="true">
									<path d="M9 3h4v4M13 3L7.5 8.5M11 9.5V13H3V5h3.5" />
								</svg>
							</a>
						)}
					</div>
					<small className={`os-mono ${isServerFailing(server) ? 'c-crit' : 'c-dim'}`}>
						{server.detail ?? (server.port ? `port ${server.port}` : 'no port')}
					</small>
				</div>
			))}
			{servers.filter(isServerFailing).map((server) => (
				<div key={`fix-${server.name}`} className="os-item offer">
					<span>
						{server.name} {server.state}
						{server.detail ? `: ${server.detail}` : ''}. Ask {label} to fix it?
					</span>
					<div className="os-btns">
						<button
							type="button"
							className="btn sm danger"
							onClick={() => run(`fix:${server.name}`)}
						>
							Fix {server.name}
						</button>
					</div>
				</div>
			))}
			{areServersRunning(live) && (
				<div className="os-btns">
					<button type="button" className="btn sm" disabled={isBusy} onClick={() => run('restart')}>
						Restart
					</button>
					<button type="button" className="btn sm ghost" onClick={() => run('stop')}>
						Stop
					</button>
				</div>
			)}
		</SideFrame>
	);
};
