// A list in the big card has no message box: its foot keeps the box's voice button, so voice is one
// click away there too, with the last request above it as on a session.
import { TurnCaption } from './TurnCaption.js';
import { VoiceButton } from './VoiceButton.js';

export const VoiceBar = ({ hint }: { hint: string }) => (
	<div className="os-dock">
		<TurnCaption />
		<div className="os-composer os-voice-bar">
			<VoiceButton />
			<span className="c-dim">{hint}</span>
		</div>
	</div>
);
