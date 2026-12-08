// The turn above the message box (turn-line.ts): the words heard as they come, dim with a pulsing
// dot; then those words while they are thought over; then where the request came from (said, typed,
// or a click that was refused), what was heard, and the reply. One element throughout, so the words
// change in place; a screen reader hears "Listening" once, never each partial, then the request whole.
import { useDictation, useWorkspace } from '@furlanluka/gen-ui-react/use-workspace';
import { useEffect, useState } from 'react';
import { takenOf, turnLineOf } from './turn-line.js';

const VIA = {
	transcript: 'Voice OS',
	model_request: 'Voice OS',
	typed: 'Typed',
	click: 'Clicked',
} as const;

export const TurnCaption = () => {
	const { turn } = useWorkspace();
	const isDictating = useDictation() !== null;
	// Opened mid-conversation, what the turn holds was heard before: only words after it are live.
	const [taken, setTaken] = useState(() => turn.heard.trim());

	useEffect(() => {
		setTaken((current) => takenOf(current, turn));
	}, [turn]);

	const line = turnLineOf({ turn, taken, isDictating });

	if (!line) {
		return null;
	}

	const via = line.kind === 'listening' ? 'Voice OS' : (VIA[line.via] ?? 'Voice OS');

	return (
		<div className={`os-turn is-${line.kind}`} role="status" aria-live="polite">
			<span className={`os-via ${via === 'Voice OS' ? 'said' : ''}`}>{via}</span>
			{line.kind === 'listening' ? (
				<span className="os-turn-text">
					<span className="os-turn-dot" aria-hidden="true" />
					<span className="sr-only">Listening</span>
					<span className="os-heard" aria-hidden="true">
						{line.heard}
					</span>
				</span>
			) : (
				<span className="os-turn-text">
					{line.heard && (
						<>
							<span className="os-heard">“{line.heard}”</span>
							{line.kind === 'answered' && <span className="os-arrow"> → </span>}
						</>
					)}
					{line.kind === 'thinking' ? (
						<span className="os-thinking">{line.heard ? ' …' : 'Thinking…'}</span>
					) : (
						<span>{line.reply}</span>
					)}
				</span>
			)}
		</div>
	);
};
