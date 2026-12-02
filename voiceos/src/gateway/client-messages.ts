import { createLogger } from '../log.js';
import type { AppClientMessage } from '../shared/protocol.js';
import type { VoiceInput } from '../speech/voice-in.js';
import { routeTyped } from '../router/router.js';
import type { Store } from '../state/store.js';

const log = createLogger('main');

interface CreateClientMessageHandlerParams {
	store: Store;
	voiceIn: Pick<VoiceInput, 'start' | 'stop' | 'cancel' | 'simulate'>;
	// VOICEOS_DEBUG_SPEECH=1: a page may inject dictated words (window.voiceos.say).
	isSpeechSimulated: boolean;
}

/** What a page's message does: clicks to the store, typing to the screen, dictation to its tab. */
export const createClientMessageHandler =
	({ store, voiceIn, isSpeechSimulated }: CreateClientMessageHandlerParams) =>
	(message: AppClientMessage, client: string): void => {
		switch (message.type) {
			case 'action':
				// Several pages can be open; the view is shared, so a switch names the page that made it.
				if (message.action.type === 'switch_view') {
					log.info('view switched', { client, view: message.action.view });
				}

				store.dispatch(message.action);

				return;
			case 'utterance':
				routeTyped(store, message.text);

				return;
			case 'ptt_start':
				voiceIn.start(client, message.sampleRate);

				return;
			case 'ptt_stop':
				voiceIn.stop(client);

				return;
			case 'ptt_cancel':
				voiceIn.cancel(client);

				return;
			case 'simulate_speech':
				if (!isSpeechSimulated) {
					log.warn('simulated speech refused: VOICEOS_DEBUG_SPEECH is not set');

					return;
				}

				voiceIn.simulate(client, message.text, message.holdMs);

				return;
		}
	};
