// The workstream's dev servers beside its session: each with its logs and link, Start, Restart,
// Stop, and Fix for one that failed (the workstream's session gets crew's fix prompt).
import { fixServerRequest, serversRequest } from './adapt.js';
import { isServerFailing } from './look.js';
import { useOsActions } from './os-context.js';
import { SideFrame } from './SideFrame.js';
import { usePending } from './use-pending.js';
import { useResource } from './use-os.js';

export const ServersCard = ({ workstream, label }: { workstream: string; label: string }) => {
	const entry = useResource({ kind: 'servers', workstream });
	const { act, setSide } = useOsActions();
	const pending = usePending();
	const servers = entry?.data?.servers ?? [];
	const isStarting = entry?.data?.isStarting ?? false;
	const lifecycle = (verb: 'start' | 'stop' | 'restart', done: string) => () =>
		void pending.run('lifecycle', () => act(serversRequest(workstream, verb), done));
	const isBusy = isStarting || pending.isPending('lifecycle');

	return (
		<SideFrame
			label="Dev servers"
			title="Dev servers"
			sub={`${label} · run them here, configure them in Set up`}
		>
			{entry?.status === 'error' && <div className="os-item c-crit">{entry.message}</div>}
			{!entry?.data && entry?.status !== 'error' && <div className="os-item c-dim">Loading…</div>}
			{entry?.data && servers.length === 0 && (
				<div className="os-item">
					<span className="c-dim">{isStarting ? 'Starting…' : 'Not running.'}</span>
					<div className="os-btns">
						<button
							type="button"
							className="btn sm primary"
							disabled={isBusy}
							onClick={lifecycle('start', `Starting ${label}'s dev servers`)}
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
							onClick={() => setSide({ kind: 'logs', server: server.name })}
						>
							<svg viewBox="0 0 16 16" aria-hidden="true">
								<path d="M3 4h10M3 8h10M3 12h6" />
							</svg>
						</button>
						{server.url && (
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
							disabled={pending.isPending(`fix:${server.name}`)}
							onClick={() =>
								void pending.run(`fix:${server.name}`, () =>
									act(
										fixServerRequest(workstream, server.name),
										`Asked ${label} to fix ${server.name}`,
									),
								)
							}
						>
							Fix {server.name}
						</button>
					</div>
				</div>
			))}
			{servers.length > 0 && (
				<div className="os-btns">
					<button
						type="button"
						className="btn sm"
						disabled={isBusy}
						onClick={lifecycle('restart', `Restarting ${label}'s dev servers`)}
					>
						Restart
					</button>
					<button
						type="button"
						className="btn sm ghost"
						disabled={pending.isPending('lifecycle')}
						onClick={lifecycle('stop', `Stopped ${label}'s dev servers`)}
					>
						Stop
					</button>
				</div>
			)}
		</SideFrame>
	);
};
