// The toasts above the message box: the session's (a change done, with its Undo; news, with its
// Open) and the tab's own.
import { useSessionClient, useWorkspace } from './workspace/use-workspace.js';
import { useEffect } from 'react';
import { listOpenNewsToasts } from './news.js';
import type { Toast } from './use-toasts.js';

export const OsToasts = ({ toasts }: { toasts: Toast[] }) => {
	const { toasts: sessionToasts, view } = useWorkspace();
	const workspace = useSessionClient();

	useEffect(() => {
		for (const id of listOpenNewsToasts(sessionToasts, view)) {
			workspace.dismissToast(id);
		}
	}, [sessionToasts, view, workspace]);

	return (
		<div className="os-toasts" role="status">
			{sessionToasts.map((each) => (
				<div key={each.id} className="os-toast">
					<span className={`dot ${each.announce?.priority === 'urgent' ? 'needs' : 'good'}`} />
					<span>{each.text}</span>
					{each.announce?.openLabel && (
						<button
							type="button"
							className="btn sm"
							onClick={() => {
								workspace.openAnnounced(each.announce?.announcementId ?? '');
								workspace.dismissToast(each.id);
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
								workspace.undo(each.historyDepth);
								workspace.dismissToast(each.id);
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
					{each.link && (
						<a className="btn sm" href={each.link.url} target="_blank" rel="noopener noreferrer">
							{each.link.label}
						</a>
					)}
				</div>
			))}
		</div>
	);
};
