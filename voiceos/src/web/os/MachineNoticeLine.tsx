// What the last change to the machines could not do, or stopped, on every screen until its ✕: dismissed
// here, it is dismissed on every device.
import { dismissNoticeRequest } from './adapt.js';
import { useOsActions } from './os-context.js';
import { useResource } from './use-os.js';

export const MachineNoticeLine = () => {
	const { act } = useOsActions();
	const notice = useResource({ kind: 'status' })?.data?.notice;

	if (!notice) {
		return null;
	}

	return (
		<div className="os-conn os-notice" role="alert">
			<span className="os-grow">{notice}</span>
			<button
				type="button"
				className="btn ghost sm"
				aria-label="Dismiss"
				onClick={() => void act(dismissNoticeRequest(notice))}
			>
				✕
			</button>
		</div>
	);
};
