// A list in the big card has no message box: its foot keeps the box's voice button, so voice is one
// click away there too, with the last request above it as on a session. Without the voice keys there
// is nothing to say: only a click's outcome shows.
import { useOsActions } from './os-context.js';
import { TurnCaption } from './TurnCaption.js';
import { VoiceButton } from './VoiceButton.js';

export const VoiceBar = ({ hint }: { hint: string }) => {
	const { canTalk } = useOsActions();

	return (
		<div className="os-dock">
			<TurnCaption />
			{canTalk && (
				<div className="os-composer os-voice-bar">
					<VoiceButton />
					<span className="c-dim">{hint}</span>
				</div>
			)}
		</div>
	);
};
