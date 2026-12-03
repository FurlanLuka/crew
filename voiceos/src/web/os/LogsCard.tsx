// One dev server's log beside its session, followed while open: a log grows without an event, so
// it is read again every few seconds (skipped while a read is still on its way).
import type { ToolViewProps } from '@furlanluka/gen-ui-react/define-tool';
import { useEffect, useState } from 'react';
import { isErrorLine } from '../components/DevLogsDialog.js';
import { isServerFailing } from './look.js';
import { useOsActions, usePane } from './os-context.js';
import { SideFrame } from './SideFrame.js';
import type { LogsPaneData } from './tools/side-tools.js';
import { useOsClient, useResource } from './use-os.js';

const FOLLOW_MS = 2_000;
const COPIED_MS = 1_500;

// A log repeats lines: each keeps its text and how many times it came before, so a line keeps its
// key as the window slides.
const numberLines = (lines: string[]): { key: string; line: string }[] => {
	const seen = new Map<string, number>();

	return lines.map((line) => {
		const count = seen.get(line) ?? 0;

		seen.set(line, count + 1);

		return { key: `${count}:${line}`, line };
	});
};

export const LogsCard = ({
	data,
	fields,
}: ToolViewProps<LogsPaneData, { workstream: string; server: string }>) => {
	const { workstream, server } = fields;
	const { label } = data;
	const client = useOsClient();
	const { run } = usePane();
	const { isPhone } = useOsActions();
	const servers = useResource({ kind: 'servers', workstream });
	const key = { kind: 'logs', workstream, server } as const;
	const entry = useResource(key);
	const [isFollowing, setIsFollowing] = useState(true);
	const [isCopied, setIsCopied] = useState(false);
	const listed = servers?.data?.servers ?? data.servers.servers;
	const shown = listed.find((each) => each.name === server);
	const lines = entry?.data?.lines ?? [];

	// A log grows without an event: while followed it is read again every few seconds.
	useEffect(() => {
		if (!isFollowing) {
			return;
		}

		const timer = setInterval(() => client.refresh(key), FOLLOW_MS);

		return () => clearInterval(timer);
	}, [client, workstream, server, isFollowing]);

	const copy = async () => {
		try {
			await navigator.clipboard.writeText(lines.join('\n'));
			setIsCopied(true);
			setTimeout(() => setIsCopied(false), COPIED_MS);
		} catch {
			// No clipboard here (an insecure origin): nothing to say beyond the button staying as it is.
		}
	};

	return (
		<SideFrame
			label={`${server} logs`}
			isWide
			back={{ label: 'Dev servers', go: () => run('servers') }}
			title={
				<>
					{server}{' '}
					<span
						className={`os-log-state ${shown && isServerFailing(shown) ? 'c-crit' : 'c-good'}`}
					>
						· {shown?.state ?? 'stopped'}
					</span>
				</>
			}
			sub={`${label} · ${shown?.url ?? 'no port'} · ${isFollowing ? 'following, new lines as they come' : 'paused'}`}
			foot={
				<>
					<button
						type="button"
						className="btn sm ghost"
						onClick={() => setIsFollowing((on) => !on)}
					>
						{isFollowing ? 'Pause' : 'Follow'}
					</button>
					<button type="button" className="btn sm ghost" onClick={() => void copy()}>
						{isCopied ? 'Copied' : 'Copy'}
					</button>
					<span className="os-grow" />
					{/* The phone board's full-screen logs end in three equal buttons, Restart the white one. */}
					<button
						type="button"
						className={isPhone ? 'btn primary' : 'btn sm'}
						onClick={() => run('restart')}
					>
						{isPhone ? 'Restart' : 'Restart dev servers'}
					</button>
				</>
			}
		>
			{listed.length > 1 && (
				<div className="os-tabs" role="tablist" aria-label="Server">
					{listed.map((each) => (
						<button
							key={each.name}
							type="button"
							role="tab"
							className="os-tab"
							aria-selected={each.name === server}
							onClick={() => each.name !== server && run(`logs:${each.name}`)}
						>
							<span className={`dot ${isServerFailing(each) ? 'needs' : 'good'}`} />
							{each.name}
						</button>
					))}
				</div>
			)}
			<div className="os-logs os-mono" role="log" aria-label="log lines">
				{entry?.status === 'error' && <div className="c-crit">{entry.message}</div>}
				{!entry?.data && entry?.status !== 'error' && <div className="c-dim">Loading…</div>}
				{entry?.data && lines.length === 0 && <div className="c-dim">Nothing logged yet.</div>}
				{numberLines(lines).map(({ key, line }) => (
					<div key={key} className={isErrorLine(line) ? 'c-crit' : ''}>
						{line || ' '}
					</div>
				))}
			</div>
		</SideFrame>
	);
};
