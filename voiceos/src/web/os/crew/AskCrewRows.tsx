// What the page leaves to the Crew session, as sentences to press: each goes into its box, to finish
// and send. In Crew's own card a whole one is sent as it is.
import { SayRows } from '../SayRows.js';
import { useAskCrew } from './ask-crew.js';
import { isToFinish } from './sentence.js';

interface AskCrewRowsProps {
	head?: string;
	asks: string[];
	isSending?: boolean;
}

export const AskCrewRows = ({ head = 'Ask Setup', asks, isSending = false }: AskCrewRowsProps) => {
	const { fill, send, isAsked } = useAskCrew();

	return (
		<SayRows
			head={head}
			rows={asks}
			isHeld={isAsked}
			onPick={(words) => (isSending && !isToFinish(words) ? void send(words) : fill(words))}
		/>
	);
};
