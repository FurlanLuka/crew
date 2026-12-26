// What waits on a yes, over the cards. It takes the keyboard: Enter on its Cancel, Esc cancels it too
// (OsTab).
import { useEffect, useRef } from 'react';
import { useSessionClient } from './workspace/use-workspace.js';

export const ConfirmBar = ({ label }: { label: string }) => {
	const workspace = useSessionClient();
	const cancelRef = useRef<HTMLButtonElement>(null);

	useEffect(() => cancelRef.current?.focus(), [label]);

	return (
		<div
			className="os-confirm"
			role="alertdialog"
			aria-label="Confirm"
			aria-describedby="os-confirm-text"
		>
			<span id="os-confirm-text">{label}</span>
			<button type="button" className="btn sm primary" onClick={() => workspace.confirm('yes')}>
				Yes
			</button>
			<button
				ref={cancelRef}
				type="button"
				className="btn sm ghost os-confirm-no"
				onClick={() => workspace.confirm('no')}
			>
				Cancel
			</button>
		</div>
	);
};
