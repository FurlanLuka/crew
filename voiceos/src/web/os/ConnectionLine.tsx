// What stands between the tab and what it shows: crew's own stream reconnecting, the session server
// slow to answer, reconnecting, taken over by another tab, newer than this page, refusing or ending
// the session. Each with what can be done about it.
import { useSessionClient, type useWorkspace } from '@furlanluka/gen-ui-react/use-workspace';
import { useConnectionStatus } from './use-os.js';

const CONNECTION_WORDS = {
	reconnecting: 'Reconnecting to the Voice OS session server…',
	replaced: 'Voice OS is open in another tab or device.',
	outdated: 'Voice OS was updated: reload the page.',
} as const;

interface ConnectionLineProps {
	connection: ReturnType<typeof useWorkspace>['connection'];
	notice: string | null;
	isSlow: boolean;
}

export const ConnectionLine = ({ connection, notice, isSlow }: ConnectionLineProps) => {
	const genui = useSessionClient();
	const crewStatus = useConnectionStatus();

	// crew's own stream first: without it what the cards show may be old, whatever the session server says.
	if (crewStatus === 'reconnecting') {
		return (
			<div className="os-conn" role="status">
				<span className="dot running" /> Reconnecting to crew's server… what you see may be out of
				date.
			</div>
		);
	}

	if (connection === 'connecting') {
		return isSlow ? (
			<div className="os-conn crit" role="alert">
				<span className="dot needs" /> Can't reach the Voice OS session server yet.
			</div>
		) : null;
	}

	if (connection === 'reconnecting' || connection === 'replaced' || connection === 'outdated') {
		return (
			<div className={`os-conn ${connection === 'reconnecting' ? '' : 'crit'}`} role="status">
				<span className={`dot ${connection === 'reconnecting' ? 'running' : 'needs'}`} />{' '}
				{CONNECTION_WORDS[connection]}
				{connection === 'replaced' && (
					<button type="button" className="btn sm" onClick={() => genui.takeOver()}>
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
				<button type="button" className="btn sm" onClick={() => void genui.reset()}>
					Try again
				</button>
			</div>
		);
	}

	return null;
};
