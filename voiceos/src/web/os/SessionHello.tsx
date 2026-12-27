// A workstream's session before anything was said: whose it is, and things to say to it; right after the
// first run, also how its project takes more repos.
import type { ApiSession } from '../../api/schema.js';
import { sendRequest } from './adapt.js';
import { keepWords } from './composer.js';
import { useOsActions, useSetupInfo } from './os-context.js';
import { SayRows } from './SayRows.js';
import { useTurnGuard } from './use-turn-guard.js';

const FIRST_WORDS = [
	'Explain how this repo is laid out',
	'Run the tests and tell me what fails',
	'Find something small to improve',
];

export const SessionHello = ({ session }: { session: ApiSession }) => {
	const { act } = useOsActions();
	const { readyRef } = useSetupInfo();
	const guard = useTurnGuard();
	const { ref, label } = session;

	const send = async (words: string) => {
		const result = await act(sendRequest(ref, words));

		// Refused: the words are kept in the box, not lost.
		if (!result.ok) {
			keepWords(ref, words);
		}
	};

	return (
		<div className="os-crew-hello">
			<p>
				This is Claude, working in its own copy of {label}. Ask about the code, or say what to
				change.
			</p>
			{readyRef === ref && (
				<p>Does your project have more repos? Tell Setup, like “add store-api to {label}”.</p>
			)}
			<SayRows
				head="You could say"
				rows={FIRST_WORDS}
				isHeld={guard.isHeld('hello')}
				onPick={(words) => guard.hold('hello', () => void send(words))}
			/>
		</div>
	);
};
