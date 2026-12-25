import { describe, it } from 'bun:test';
import type { z } from 'zod';
import {
	type GoldenInput,
	type GoldenRules,
	expectGolden,
} from '../../../test/support/os-golden.js';
import {
	announcementSchema,
	clientMessageSchema,
	dictatedParamOf,
	unboundVerbatimOf,
} from '../../shared/os-protocol.js';
import { candidatesOf, confirmTextOf, sayable, suggestionsOf } from './candidates.js';
import * as decideRules from './decide.js';
import { planUndo, pruneToTools, pushHistory, retainedResultIds } from './history.js';
import { screenOf, toWorkspaceView } from './view.js';
import * as rules from './workspace-rules.js';

// Recorded as a map: a tool missing from it is its own slot.
const slotOf =
	(input: GoldenInput) =>
	(tool: string): string =>
		input.slots?.[tool] ?? tool;

const WORKSPACE_RULES: GoldenRules = {
	stillOffers: (i) => rules.stillOffers(i.pane, i.action),
	groupKeyOf: (i) => rules.groupKeyOf(i.tool, i.args),
	openGroup: (i) => rules.openGroup(i.state, i),
	openBeside: (i) => rules.openBeside(i.state, { pane: i.pane, slotOf: slotOf(i) }),
	replacePane: (i) => rules.replacePane(i.state, i.paneId, i.pane),
	updatePane: (i) => rules.updatePane(i.state, i.paneId, i.patch),
	setPaneErrors: (i) => rules.setPaneErrors(i.state, i.paneId, i.errors),
	closePane: (i) => rules.closePane(i.state, i.paneId),
	focusGroup: (i) => rules.focusGroup(i.state, i.groupId),
	setActive: (i) => rules.setActive(i.state, i.paneId),
	place: (i) => rules.place(i.state, { ...i, slotOf: slotOf(i) }),
	placeView: (i) => rules.placeView(i.state, { ...i, slotOf: slotOf(i) }),
	parkConfirmation: (i) => rules.parkConfirmation(i.state, i.pending),
	backOf: (i) => rules.backOf(i.state),
	pushHistory: (i) => pushHistory(i.history, i.entry),
	planUndo: (i) => planUndo(i.history),
	pruneToTools: (i) => pruneToTools({ ...i, names: new Set(i.names) }),
	retainedResultIds: (i) => retainedResultIds(i.state, i.history),
	candidatesOf: (i) => candidatesOf(i),
	suggestionsOf: (i) => suggestionsOf(i),
	sayable: (i) => sayable(i.label),
	confirmTextOf: (i) => confirmTextOf(i.text, i.args, i.entities),
	shortLabel: (i) => decideRules.shortLabel(i.c),
	decide: (i) => decideRules.decide(i),
	resetPageOnChange: (i) => decideRules.resetPageOnChange(i.before, i.after),
	copyOwnWords: (i) => decideRules.copyOwnWords(i),
	pieceOf: (i) => decideRules.pieceOf(i.whole, i.piece),
	acceptedArgs: (i) => decideRules.acceptedArgs(i.params, i.args),
	questionFor: (i) => decideRules.questionFor(i),
	planExecute: (i) => decideRules.planExecute(i),
	toWorkspaceView: (i) => toWorkspaceView(i),
	screenOf: (i) => screenOf(i.state),
	unboundVerbatimOf: (i) => unboundVerbatimOf(i.action),
	dictatedParamOf: (i) => dictatedParamOf(i.action),
};

const parse =
	(schema: z.ZodType) =>
	({ value }: GoldenInput): unknown => {
		const parsed = schema.safeParse(value);

		return { success: parsed.success, data: parsed.success ? parsed.data : null };
	};

describe('recorded cases', () => {
	it('the workspace rules → what the hosted server answered', () => {
		expectGolden('workspace.jsonl', 1300, WORKSPACE_RULES);
	});

	it('what the browser may send → accepted and refused as before', () => {
		expectGolden('protocol.jsonl', 143, {
			parseClientMessage: parse(clientMessageSchema),
			parseAnnouncement: parse(announcementSchema),
		});
	});
});
