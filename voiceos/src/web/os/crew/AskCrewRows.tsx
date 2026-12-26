// What the page leaves to the Crew session, as sentences to press: each goes into its box, to finish
// and send. In Crew's own card a whole one is sent as it is.
import { useAskCrew } from './ask-crew.js';
import { isToFinish, labelOf } from './sentence.js';

const SAY_ICON = (
	<svg viewBox="0 0 16 16" aria-hidden="true">
		<path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" />
	</svg>
);

interface AskCrewRowsProps {
	head?: string;
	asks: string[];
	isSending?: boolean;
}

export const AskCrewRows = ({ head = 'Ask Crew', asks, isSending = false }: AskCrewRowsProps) => {
	const { fill, send, isAsked } = useAskCrew();

	return (
		<section className="ask-crew" aria-label={head}>
			<div className="os-lbl">{head}</div>
			{asks.map((words) => (
				<button
					key={words}
					type="button"
					className="os-row-btn"
					disabled={isAsked}
					onClick={() => (isSending && !isToFinish(words) ? void send(words) : fill(words))}
				>
					{SAY_ICON}
					<span>{labelOf(words)}</span>
				</button>
			))}
		</section>
	);
};
