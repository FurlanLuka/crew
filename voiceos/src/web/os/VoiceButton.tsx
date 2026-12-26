// Voice for the whole tab: the session listens and speaks, and what is said takes the same path as
// a click. Not drawn without the voice keys. On as the tab opens (use-auto-voice.ts) unless turned off here, which this browser keeps.
import { useSessionClient, useWorkspace } from './workspace/use-workspace.js';
import { chooseVoice } from './auto-voice.js';
import { useOsActions } from './os-context.js';

const LABELS = {
	off: 'Talk to Voice OS',
	connecting: 'Voice is connecting…',
	on: 'Voice on: listening. Turn it off',
	error: 'Voice could not start: try again',
	paused: 'Not listening: say “listen”, or press to go on',
} as const;

export const VoiceButton = () => {
	const { voice, connection, view } = useWorkspace();
	const client = useSessionClient();
	const { canTalk } = useOsActions();
	const isOn = voice.status === 'on' || voice.status === 'connecting';
	const isPaused = voice.status === 'on' && view?.isPaused === true;
	const shown = isPaused ? 'paused' : voice.status;

	if (!canTalk) {
		return null;
	}

	return (
		<button
			type="button"
			className={`os-voice voice-${shown}`}
			data-voice={shown}
			aria-pressed={shown === 'on'}
			// Named for what it is; pressed says whether it listens, the title says the rest.
			aria-label="Talk"
			title={voice.status === 'error' ? voice.message : LABELS[shown]}
			disabled={connection !== 'open'}
			onClick={() => {
				if (isPaused) {
					client.listen();

					return;
				}

				chooseVoice(!isOn);
				client.setVoice(!isOn);
			}}
		>
			{shown === 'on' ? (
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
