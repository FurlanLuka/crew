// News about a session already open needs no toast: once its session is the big card (opened by
// voice, by a click, or on screen when the news came), the toast goes.
import type { Toast as GenuiToast } from '@furlanluka/gen-ui-react/session-client';
import type { WorkspaceView } from '@furlanluka/gen-ui-workspace/protocol';
import { refOfNewsId, TOOL } from '../../shared/genui-tools.js';

const SESSION_TOOLS: string[] = [TOOL.session, TOOL.task];

export const listOpenNewsToasts = (toasts: GenuiToast[], view: WorkspaceView | null): string[] => {
	const centre = view?.groups[0];
	const open = new Set(
		(centre?.panes ?? [])
			.filter((pane) => SESSION_TOOLS.includes(pane.tool) && typeof pane.args.ref === 'string')
			.map((pane) => pane.args.ref as string),
	);

	return toasts
		.filter((toast) => {
			const ref = toast.announce ? refOfNewsId(toast.announce.announcementId) : null;

			return ref !== null && open.has(ref);
		})
		.map((toast) => toast.id);
};
