import { describe, it } from 'bun:test';
import { expectGolden, type GoldenInput, type GoldenRules } from '../../test/support/os-golden.js';
import { brokenResultRequestId, isSupportedProtocol } from './client-dispatch.js';
import { closeReasonOf, limitKindOf } from './limits.js';
import { ASSISTANT } from './providers/assistant.js';
import { haikuBodyOf, replySystemOf } from './providers/haiku.js';
import { jevBodyOf, jevRequestOf } from './providers/jev.js';
import { takeToken } from './rate-limit.js';
import { announcedActionOf } from './session/announced-offer.js';
import { chipCommandOf } from './session/chip-command.js';
import { commandOf } from './session/command.js';
import { dictationStep, piecesOf, textOf } from './session/dictation.js';
import { codeOf, toOmnioResult, withPrefix } from './session/outcome.js';
import {
	droppedPrefixOf,
	midSentence,
	mutationVerdictOf,
	undoVerdictOf,
} from './session/session-rules.js';
import { instructionsOf, omnioCreateBodyOf } from './voice/omnio-prompt.js';
import { compactScreen, omnioFrameOf, requestOf, toToolResult } from './voice/omnio-wire.js';
import { foldQuiet, isQuiet } from './voice/relay-quiet.js';
import { relayStep } from './voice/relay-step.js';

// The relay also keeps why Omnio refused a frame, for the log; the recordings are older than that.
const frameAsRecorded = (data: string) => {
	const frame = omnioFrameOf(data);

	return frame.kind === 'other' ? { kind: frame.kind, type: frame.type } : frame;
};

// Recorded before a field could name its own words.
const DEFAULT_WORDS = { start: 'input', send: 'send', cancel: 'cancel' };

const RULES: GoldenRules = {
	textOf: (i) => textOf(i.dictation),
	dictationStep: (i) => dictationStep({ words: DEFAULT_WORDS, ...i.dictation }, i.heard, i.pauses),
	piecesOf: (i) => piecesOf(i.text),
	jevRequestOf: (i) => jevRequestOf(i),
	jevBody: (i) => jevBodyOf(i.state, i.questions),
	llmBody: (i) => JSON.stringify(haikuBodyOf(i, i.model, i.assistant ?? ASSISTANT)),
	replySystemOf: (i) => replySystemOf(i),
	instructionsOf: (i) => instructionsOf(i),
	omnioCreateBody: (i) => omnioCreateBodyOf(i),
	compactScreen: (i) => compactScreen(i.screen, i.limit),
	toToolResult: (i) => toToolResult(i.outcome, i.screen),
	toOmnioResult: (i) => toOmnioResult(i.outcome),
	omnioFrameOf: (i) => frameAsRecorded(i.data),
	requestOf: (i) => requestOf(i.args),
	relayStep: (i) => relayStep(i.state, i.event),
	foldQuiet: (i) => foldQuiet(i.state, i.event, i.now),
	isQuiet: (i) => isQuiet(i.state, i.now),
	chipCommandOf: (i) => chipCommandOf(i),
	commandOf: (i) => commandOf(i.candidate, i.args, i, i.dictated),
	mutationVerdictOf: (i) => mutationVerdictOf(i.out),
	undoVerdictOf: (i) => undoVerdictOf(i.out),
	droppedPrefixOf: (i) => droppedPrefixOf(i.dropped ?? null),
	midSentence: (i) => midSentence(i.label),
	// Its exact words ("go there") are crew's own
	announcedActionOf: (i) => {
		const announced = announcedActionOf(i);

		return announced && { ...announced, action: { ...announced.action, exact: undefined } };
	},
	withPrefix: (i) => withPrefix(i.prefix, i.outcome),
	codeOf: (i) => codeOf(i.outcome),
	takeToken: (i: GoldenInput) => takeToken(i.bucket, i.rule, i.nowMs),
	// The page logs through crew's own log now: that frame is gone
	limitKindOf: ({ message }) => (message.type === 'log' ? 'log' : limitKindOf(message)),
	closeReasonOf: (i) => closeReasonOf(i.message),
	brokenResultRequestId: (i) => brokenResultRequestId(i.frame),
	isSupportedProtocol: (i) => isSupportedProtocol(i.version),
};

/** The hosted server's own: its routes, its proxy and its settings. */
const LEFT_OUT = ['routeOf', 'clientAddressOf', 'limitsOf'];

describe('recorded cases', () => {
	it('prompts, model bodies, voice frames and session helpers → what the hosted server answered', () => {
		expectGolden('server.jsonl', 1303, RULES, LEFT_OUT);
	});
});
