import { describe, expect, it } from 'bun:test';
import { listeningCommandOf } from '../../../os/rules/listening.js';
import { rootsFor } from '../tools/registry.js';
import { sessionActions, toSessionPaneData } from '../tools/session-tools.js';
import { ids, main, overview } from '../tools/tool-fixtures.js';
import { SAY_GROUPS } from './say-examples.js';

const EXAMPLES = SAY_GROUPS.flatMap((group) => group.examples);

describe('"What you can say"', () => {
	const roots = rootsFor(null).map((root) => root.id);
	// A session at work: stop is offered only then.
	const onSession = ids(
		sessionActions(toSessionPaneData({ ...main, status: 'running' }, overview())),
	).flatMap((id) => [id, id.split(':')[0]]);

	it.each(EXAMPLES.map((example) => [example.says, example.action] as const))(
		'“%s” → an action that is there',
		(says, action) => {
			if (action.on === 'voice') {
				expect(listeningCommandOf(says) as string).toBe(action.id);

				return;
			}

			expect(action.on === 'anywhere' ? roots : onSession).toContain(action.id);
		},
	);
});
