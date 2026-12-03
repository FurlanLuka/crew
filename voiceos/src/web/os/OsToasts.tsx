// The toasts above the message box: generative-ui's (a change done, with its Undo; news, with its
// Open) and the tab's own.
import { useSessionClient, useWorkspace } from '@furlanluka/gen-ui-react/use-workspace';
import { useEffect } from 'react';
import { listOpenNewsToasts } from './news.js';
import type { Toast } from './use-toasts.js';

export const OsToasts = ({ toasts }: { toasts: Toast[] }) => {
	const { toasts: genuiToasts, view } = useWorkspace();
	const genui = useSessionClient();

	useEffect(() => {
		for (const id of listOpenNewsToasts(genuiToasts, view)) {
			genui.dismissToast(id);
		}
	}, [genuiToasts, view, genui]);

	return (
		<div className="os-toasts" role="status">
			{genuiToasts.map((each) => (
				<div key={each.id} className="os-toast">
					<span className={`dot ${each.announce?.priority === 'urgent' ? 'needs' : 'good'}`} />
					<span>{each.text}</span>
					{each.announce?.openLabel && (
						<button
							type="button"
							className="btn sm"
							onClick={() => {
								genui.openAnnounced(each.announce?.announcementId ?? '');
								genui.dismissToast(each.id);
							}}
						>
							Open
						</button>
					)}
					{each.undoable && (
						<button
							type="button"
							className="btn sm ghost"
							onClick={() => {
								genui.undo(each.historyDepth);
								genui.dismissToast(each.id);
							}}
						>
							Undo
						</button>
					)}
				</div>
			))}
			{toasts.map((each) => (
				<div key={each.id} className="os-toast">
					<span className={`dot ${each.tone}`} />
					<span>{each.text}</span>
				</div>
			))}
		</div>
	);
};
