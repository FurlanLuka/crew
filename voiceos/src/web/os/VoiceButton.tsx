// Voice for the whole tab: generative-ui listens and speaks, and what is said takes the same path as
// a click. On as the tab opens (use-auto-voice.ts) unless turned off here, which this browser keeps.
import { useSessionClient, useWorkspace } from '@furlanluka/gen-ui-react/use-workspace';
import { chooseVoice } from './auto-voice.js';

const LABELS = {
	off: 'Talk to Voice OS',
	connecting: 'Voice is connecting…',
	on: 'Voice on: listening. Turn it off',
	error: 'Voice could not start: try again',
} as const;

export const VoiceButton = () => {
	const { voice, connection } = useWorkspace();
	const client = useSessionClient();
	const isOn = voice.status === 'on' || voice.status === 'connecting';

	return (
		<button
			type="button"
			className={`os-voice voice-${voice.status}`}
			data-voice={voice.status}
			aria-pressed={voice.status === 'on'}
			// Named for what it is; pressed says whether it listens, the title says the rest.
			aria-label="Talk"
			title={voice.status === 'error' ? voice.message : LABELS[voice.status]}
			disabled={connection !== 'open'}
			onClick={() => {
				chooseVoice(!isOn);
				client.setVoice(!isOn);
			}}
		>
			{voice.status === 'on' ? (
				<span className="os-wave" aria-hidden="true">
					<i />
					<i />
					<i />
				</span>
			) : (
				<svg viewBox="0 0 24 24" aria-hidden="true">
					<path d="M3 12h2M7 8v8M11 5v14M15 8v8M19 11v2" />
				</svg>
			)}
		</button>
	);
};
