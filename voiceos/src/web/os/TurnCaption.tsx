// The last request and what came of it, above the message box: where it came from (said, clicked,
// typed), what was heard, and the reply. A request still being worked out says so.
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

	if (!isThinking && !turn.reply) {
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
