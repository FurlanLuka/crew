// The rows as the page tells its session about them: refs and names, never more. The same rows keep
// their identity between polls, so a page that shows nothing new reports nothing.
import { useMemo } from 'react';
import type { CrewRowGroup } from '../../crew/everywhere.js';
import type { CrewPageData } from '../tools/crew-tools.js';

export const useNamedRows = (groups: CrewRowGroup[], isAllRead: boolean): CrewPageData => {
	const rows = groups
		.flatMap((group) => group.rows)
		.map((row) => ({
			id: row.id,
			name: row.title,
			isFailed: row.state?.kind === 'failed',
		}));
	const listed = JSON.stringify(rows.length > 0 || isAllRead ? rows : null);

	return useMemo(() => ({ rows: JSON.parse(listed) as CrewPageData['rows'] }), [listed]);
};
