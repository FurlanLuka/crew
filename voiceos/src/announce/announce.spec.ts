import { describe, expect, it } from 'bun:test';
import { configureLog } from '../log.js';
import { type AnnounceWriters, createAnnouncer } from './announce.js';
import type { Narration, NarratorInput } from './narrator-prompt.js';
import type { RecapInput } from './recap.js';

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
			writeRecap: async () => null,
			wordFollowUp: async () => null,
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

	it('an aside answered with its own line → said as it is', async () => {
		expect(
			await announcerWith({})({
				kind: 'aside_answered',
				label: 'checkout-api/main',
				question: 'which port?',
				answer: '<spoken>Port 51049.</spoken>',
				isFocused: false,
			}),
		).toEqual({ text: 'Port 51049.', priority: 'high' });
	});

	it('a status asked → the worded recap, or the plain one when no words come back', async () => {
		const recap: RecapInput = { window: 'the last hour', isOneSession: false, sessions: [] };

		expect(
			await announcerWith({ writeRecap: async () => 'All quiet.' })({
				kind: 'status_asked',
				recap,
			}),
		).toEqual({ text: 'All quiet.', priority: 'high' });
		expect(await announcerWith({})({ kind: 'status_asked', recap })).toEqual({
			text: 'Nothing new in the last hour.',
			priority: 'high',
		});
	});

	it('a follow-up → the worded line, or the fixed text', async () => {
		const event = {
			kind: 'follow_up' as const,
			facts: { kind: 'sent' as const, label: 'checkout main', offersSwitch: false },
			fixedText: 'Sent to checkout main.',
		};

		expect(
			await announcerWith({ wordFollowUp: async () => 'Passed to checkout main.' })(event),
		).toEqual({ text: 'Passed to checkout main.', priority: 'high' });
		expect(await announcerWith({})(event)).toEqual({
			text: 'Sent to checkout main.',
			priority: 'high',
		});
	});
});
