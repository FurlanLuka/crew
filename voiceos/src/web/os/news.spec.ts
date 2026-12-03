import { describe, expect, it } from 'bun:test';
import type { Toast } from '@furlanluka/gen-ui-react/session-client';
import type { WorkspaceView } from '@furlanluka/gen-ui-workspace/protocol';
import { newsIdOf, refOfNewsId } from '../../shared/genui-tools.js';
import { listOpenNewsToasts } from './news.js';

const news = (ref: string, id = 'n'): Toast => ({
	id,
	text: `${ref}: done`,
	undoable: false,
	historyDepth: 0,
	announce: { announcementId: newsIdOf('b1', ref, 'i9'), priority: 'urgent', openLabel: 'Open' },
});

const viewOf = (...groups: { tool: string; ref: string }[][]): WorkspaceView =>
	({
		groups: groups.map((panes, index) => ({
			id: `g${index}`,
			title: '',
			panes: panes.map((pane, at) => ({
				id: `p${index}${at}`,
				tool: pane.tool,
				args: { ref: pane.ref },
			})),
		})),
	}) as unknown as WorkspaceView;

describe('news ids', () => {
	it.each([
		['store-front/main', 'store-front/main'],
		['vm1:store-front/main#2', 'vm1:store-front/main#2'],
	])('%s → named back from its id', (ref, back) =>
		expect(refOfNewsId(newsIdOf('b1', ref, 'i9'))).toBe(back),
	);

	it('an id that is not crew news → no session', () => {
		expect(refOfNewsId('n34')).toBeNull();
	});
});

describe('listOpenNewsToasts', () => {
	it('news of the session that is the big card → dismissed; of one parked or elsewhere → kept', () => {
		const toasts = [
			news('chat/ab12', 'open'),
			news('checkout/main', 'parked'),
			news('signals/main', 'off'),
		];
		const view = viewOf(
			[
				{ tool: 'session', ref: 'chat/ab12' },
				{ tool: 'dev-servers', ref: 'signals/main' },
			],
			[{ tool: 'session', ref: 'checkout/main' }],
		);

		expect(listOpenNewsToasts(toasts, view)).toEqual(['open']);
	});

	it('a task on screen → its news goes; a toast that is not news → never', () => {
		const done: Toast = { id: 'd', text: 'Sent.', undoable: false, historyDepth: 0 };

		expect(
			listOpenNewsToasts(
				[news('store-front/main#2', 't'), done],
				viewOf([{ tool: 'task', ref: 'store-front/main#2' }]),
			),
		).toEqual(['t']);
		expect(listOpenNewsToasts([news('store-front/main')], null)).toEqual([]);
	});
});
