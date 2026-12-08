import { describe, expect, it } from 'bun:test';
import { configureLog } from '../log.js';
import { type AnnounceWriters, createAnnouncer } from './announce.js';
import type { Narration, NarratorInput } from './narrator-prompt.js';

configureLog({ quiet: true });

const narration = (patch: Partial<Narration>): Narration => ({
	speak: true,
	needs_user: false,
	priority: 'normal',
	text: '',
	...patch,
});

const announcerWith = (writers: Partial<AnnounceWriters>) =>
	createAnnouncer({
		apiKey: null,
		writers: {
			narrate: async () => narration({ speak: false }),
			...writers,
		},
	});

const TURN = {
	kind: 'turn_ended' as const,
	label: 'checkout-api/main',
	asked: 'run the tests',
	isFocused: true,
	isReportPromised: false,
};

describe('announce', () => {
	it("a turn with its own spoken line → that line, high, and the narrator isn't asked", async () => {
		const asked: NarratorInput[] = [];
		const announce = announcerWith({
			narrate: async (input) => {
				asked.push(input);

				return narration({ text: 'unused' });
			},
		});

		expect(
			await announce({ ...TURN, text: '<spoken>All 412 tests pass.</spoken>\n\nDetails…' }),
		).toEqual({ text: 'All 412 tests pass.', priority: 'high' });
		expect(asked).toEqual([]);
	});

	it("a turn without one → the narrator's line on the text without tags; silent → nothing", async () => {
		const asked: NarratorInput[] = [];
		const announce = announcerWith({
			narrate: async (input) => {
				asked.push(input);

				return narration({ text: 'Tests pass.', priority: 'normal' });
			},
		});

		expect(await announce({ ...TURN, text: 'All good.' })).toEqual({
			text: 'Tests pass.',
			priority: 'normal',
		});
		expect(asked[0]).toMatchObject({
			label: 'checkout-api/main',
			text: 'All good.',
			focused: true,
		});
		expect(await announcerWith({})({ ...TURN, text: 'Nothing to say.' })).toBeNull();
	});

	it("a promised report the narrator kept quiet on → the session's first sentence, high", async () => {
		const announce = announcerWith({});

		expect(
			await announce({
				...TURN,
				text: 'Deployed to staging. Logs follow.',
				isReportPromised: true,
			}),
		).toEqual({ text: 'Deployed to staging.', priority: 'high' });
	});
});
