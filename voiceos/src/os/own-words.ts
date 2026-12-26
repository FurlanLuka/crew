import { createLogger } from '../log.js';
import type { ActionSpec, Args } from '../shared/os-protocol.js';
import type { HaikuClient } from './providers/haiku.js';
import { pieceOf } from './rules/decide.js';

const log = createLogger('os');

interface OwnPiecesParams {
	haiku: HaikuClient;
	/** The whole request, under each field it was copied to */
	copied: Args;
	action: ActionSpec;
	turnId: string;
	isOpening?: boolean;
}

/**
 * Narrows each copied request to the part that is the text ("add a note that …" loses its lead-in). Haiku
 * points the part out, and `pieceOf` cuts it from the person's words, so a model never writes the value; a
 * failed or unusable answer leaves the whole request. A request that only opens or asks for the action
 * (`isOpening`) may hold no text at all: an empty answer to it is kept as one.
 */
export const ownPiecesOf = async ({
	haiku,
	copied,
	action,
	turnId,
	isOpening = false,
}: OwnPiecesParams): Promise<Args> => {
	const names = Object.keys(copied);
	const whole = names.map((name) => copied[name]).find((v) => typeof v === 'string') ?? '';

	if (!whole || !haiku.quote) {
		return copied;
	}

	try {
		const pieces = await haiku.quote({
			request: whole,
			label: action.label,
			...(isOpening ? { opening: true } : {}),
			params: Object.fromEntries(
				names.flatMap((name) => {
					const param = action.params[name];

					return param ? [[name, param]] : [];
				}),
			),
		});

		return Object.fromEntries(
			names.map((name) => [
				name,
				isOpening && pieces[name] === '' ? '' : pieceOf(whole, pieces[name]),
			]),
		);
	} catch (error) {
		log.warn('own words kept whole', { turnId, error: String(error) });

		return copied;
	}
};
