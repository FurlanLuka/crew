// Why voice is not on, over the cards: the browser waits for a tap, or it could not start.
import { ROOT } from './tools/registry.js';
import { useAutoVoice } from './use-auto-voice.js';
import { useRootChip } from './use-root-chip.js';
import { useWorkspace } from './workspace/use-workspace.js';

export const VoiceAlert = () => {
	const { voice } = useWorkspace();
	const roots = useRootChip();
	const blocked = useAutoVoice();

	if (blocked) {
		// Voice that started by itself and never got the mic: a tap is what the browser waits for.
		return (
			<div className="os-conn crit os-voice-hint" role="alert">
				<span className="dot needs" /> <strong>Tap the mic to start voice</strong>
				{blocked.message && <span className="c-dim">{blocked.message}</span>}
			</div>
		);
	}

	return voice.status === 'error' ? (
		<div className="os-conn crit" role="alert">
			<span className="dot needs" /> {voice.message || 'Voice could not start.'}
			{voice.cause === 'mic' && ' Tap the mic to try again.'}
			{voice.cause === 'key' && (
				<button type="button" className="btn ghost sm" onClick={() => roots.run(ROOT.voiceKeys)}>
					Open the voice keys
				</button>
			)}
		</div>
	) : null;
};
