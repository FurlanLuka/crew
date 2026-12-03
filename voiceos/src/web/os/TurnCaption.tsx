// The last request and what came of it, above the message box: where it came from (said, typed, or
// a click that was refused), what was heard, and the reply. A request still being worked out says so.
import { useWorkspace } from '@furlanluka/gen-ui-react/use-workspace';

const VIA = {
	transcript: 'Voice OS',
	model_request: 'Voice OS',
	typed: 'Typed',
	click: 'Clicked',
} as const;

export const TurnCaption = () => {
	const { turn } = useWorkspace();
	const isThinking = turn.phase === 'thinking';

	// A click says nothing of its own here (its card shows what came of it), unless it was refused:
	// then its call names why.
	const isQuietClick = turn.via === 'click' && !turn.call;

	if (isQuietClick || (!isThinking && !turn.reply)) {
		return null;
	}

	const via = VIA[turn.via] ?? 'Voice OS';

	return (
		<div className="os-turn" role="status" aria-live="polite">
			<span className={`os-via ${via === 'Voice OS' ? 'said' : ''}`}>{via}</span>
			{turn.heard && turn.via !== 'click' && (
				<>
					<span className="os-heard">“{turn.heard}”</span>
					<span>→</span>
				</>
			)}
			<span>{isThinking ? 'Thinking…' : turn.reply}</span>
		</div>
	);
};
