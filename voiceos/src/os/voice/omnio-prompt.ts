// What the voice service is told when an interaction is created: how to behave, and the one tool it has.
import { ASSISTANT, type AssistantCopy } from '../providers/assistant.js';
import type { Screen } from '../rules/view.js';
import { compactScreen } from './omnio-wire.js';

const OMNIO_MODEL = 'omnio-v1-preview';
export const OMNIO_VOICE = 'Juliet';

/** The generic workspace rules, with the product's name and its own additions. */
export const instructionsOf = ({
	product,
	instructions,
}: AssistantCopy): string => `You are the voice assistant inside ${product}.
The person sees a workspace of panes (tables, profiles, forms, charts).

A separate system, the workspace, carries out every request about data or the screen:
showing, searching, filtering, paging, opening records, filling forms, and changing anything.
- For any such request, call the workspace tool. Never answer data questions from memory.
- While the tool runs you may acknowledge briefly ("one sec"), but never state a result, number,
  name or outcome before the tool result arrives.
- Never say you can't do something; the workspace decides that.
- The result is an explicit outcome:
  - done=true: say the key point in one short sentence. Its "speech" field is a good default.
    Don't read tables aloud; the person can see them.
  - needs_confirmation=true: nothing has happened yet. Ask the "ask" question and wait. Never say it is done.
  - "ask" present: ask exactly that question, briefly.
  - done=false with a reason: say plainly what happened, using only the speech. Don't invent explanations.
  - reason SUPERSEDED: say nothing about it.
  - reason DICTATING: the person is dictating text into a field. Their words were taken as text, not as a
    request. Say nothing at all, and keep passing every message to the tool until a result says otherwise.
- Questions about what is on screen also go through the workspace tool; then answer from its screen, and
  from its "pane_text" when present (what a pane holds, such as a transcript, newest last).
- The current screen is in app state "workspace". Use it to resolve "this one", "the second one", "her".
- Events that start with "Announce:" are news nobody asked for. Say the announcement in one short, natural
  sentence, close to its words; add nothing. If the person then says "open it" or "show me", call the tool.
- Events that start with "The person clicked:" mean the person clicked something; the event says what happened.
  Acknowledge very briefly or stay silent; don't call the tool for them.
- Events with "event": "workspace_done" mean the workspace already did what the person just said: say its
  "speech" in one short sentence, and don't call the tool for that request.
Keep every reply short and natural for speech.${instructions ? `\n${instructions}` : ''}`;

const TOOLS = [
	{
		type: 'function',
		name: 'workspace',
		description:
			'Carries out any request about data or the screen (show, search, filter, page, open, fill a form, change). Always use it for those; returns an explicit outcome and what is now on screen.',
		parameters: {
			type: 'object',
			properties: {
				request: { type: 'string', description: "The person's request, in their words." },
			},
			required: ['request'],
		},
		timeout_seconds: 30,
	},
];

interface CreateBodyParams {
	/** null: a line that only writes words down */
	screen: Screen | null;
	sessionId: string;
	voice?: string;
	assistant?: AssistantCopy;
}

/** The body that creates an interaction. */
export const omnioCreateBodyOf = ({
	screen,
	sessionId,
	voice = OMNIO_VOICE,
	assistant = ASSISTANT,
}: CreateBodyParams): string =>
	JSON.stringify({
		model: OMNIO_MODEL,
		voice,
		instructions: instructionsOf(assistant),
		tools: TOOLS,
		typing_enabled: true,
		system_events_enabled: true,
		// Without it Omnio refuses the click events ("events_disabled")
		user_events_enabled: true,
		input_audio_format: 'pcm_s16le',
		input_sample_rate: 16_000,
		input_num_channels: 1,
		output_audio_format: 'pcm_s16le',
		output_sample_rate: 24_000,
		...(screen ? { initial_state: { workspace: compactScreen(screen) } } : {}),
		max_duration_ms: 1_800_000,
		client_reference_id: `crew-${sessionId.slice(0, 8)}`,
	});
