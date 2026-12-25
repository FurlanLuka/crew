// What stands between the tab and what it shows: crew's own stream reconnecting, the tab's
// session slow to open, reconnecting, taken over by another tab, newer than this page, refused or
// ended. Each with what can be done about it.
import { useSessionClient, type useWorkspace } from './workspace/use-workspace.js';
import { CHAT_PATH } from './nav.js';
import { useStreamStatus } from './use-os.js';

const CONNECTION_WORDS = {
	reconnecting: 'Reconnecting to Voice OS…',
	replaced: 'Voice OS is open in another tab or device.',
	outdated: 'Voice OS was updated: reload the page.',
} as const;

interface ConnectionLineProps {
	connection: ReturnType<typeof useWorkspace>['connection'];
	notice: string | null;
	isSlow: boolean;
}

export const ConnectionLine = ({ connection, notice, isSlow }: ConnectionLineProps) => {
	const workspace = useSessionClient();
	const crewStatus = useStreamStatus();

	// crew's own stream first, and alone: without it nothing on the page can act, whatever the tab's
	// session says.
	if (crewStatus === 'reconnecting') {
		return (
			<div className="os-conn crit" role="status">
				<span className="dot needs" /> Can't reach crew's server. Run <code>crew</code> in a
				terminal. Reconnecting…
			</div>
		);
	}

	// The tab's session is not there yet: the tab waits for it, Chat does not need it.
	if ((connection === 'connecting' && isSlow) || connection === 'reconnecting') {
		return (
			<div
				className={`os-conn ${connection === 'reconnecting' ? '' : 'crit'}`}
				role={connection === 'reconnecting' ? 'status' : 'alert'}
			>
				<span className={`dot ${connection === 'reconnecting' ? 'running' : 'needs'}`} />{' '}
				{connection === 'reconnecting'
					? CONNECTION_WORDS.reconnecting
					: "Voice OS hasn't opened yet."}{' '}
				Chat works without it.
				<button type="button" className="btn sm" onClick={() => location.assign(CHAT_PATH)}>
					Open Chat
				</button>
				<button type="button" className="btn sm" onClick={() => void workspace.reset()}>
					Try again
				</button>
			</div>
		);
	}

	if (connection === 'connecting') {
		return null;
	}

	if (connection === 'replaced' || connection === 'outdated') {
		return (
			<div className="os-conn crit" role="status">
				<span className="dot needs" /> {CONNECTION_WORDS[connection]}
				{connection === 'replaced' && (
					<button type="button" className="btn sm" onClick={() => workspace.takeOver()}>
						Use it here
					</button>
				)}
				{connection === 'outdated' && (
					<button type="button" className="btn sm" onClick={() => location.reload()}>
						Reload
					</button>
				)}
			</div>
		);
	}

	if (connection === 'refused' || connection === 'ended') {
		return (
			<div className="os-conn crit" role="alert">
				<span className="dot needs" />{' '}
				{connection === 'refused' ? "Voice OS can't open: " : 'Voice OS was closed: '}
				{notice}
				<button type="button" className="btn sm" onClick={() => void workspace.reset()}>
					Try again
				</button>
			</div>
		);
	}

	return null;
};
