// Sentences to press instead of typing them.
import { labelOf } from './crew/sentence.js';

const SAY_ICON = (
	<svg viewBox="0 0 16 16" aria-hidden="true">
		<path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" />
	</svg>
);

interface SayRowsProps {
	head: string;
	rows: string[];
	isHeld: boolean;
	onPick: (words: string) => void;
}

export const SayRows = ({ head, rows, isHeld, onPick }: SayRowsProps) => (
	<section className="ask-crew" aria-label={head}>
		<div className="os-lbl">{head}</div>
		{rows.map((words) => (
			<button
				key={words}
				type="button"
				className="os-row-btn"
				disabled={isHeld}
				onClick={() => onPick(words)}
			>
				{SAY_ICON}
				<span>{labelOf(words)}</span>
			</button>
		))}
	</section>
);
