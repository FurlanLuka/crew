// Without the voice keys everything but talking works: one quiet line says so above the box, until
// it is waved away in this browser. Never during the first run: its first step had the keys, and nothing
// leads out of it.
import { ROOT_VOICE_KEYS } from './root-ids.js';
import { useOsActions, useSetupInfo } from './os-context.js';
import { useDismissed } from './use-dismissed.js';
import { useRootChip } from './use-root-chip.js';

export const VoiceOffLine = () => {
	const { canTalk } = useOsActions();
	const { isOn: isSettingUp } = useSetupInfo();
	const roots = useRootChip();
	const [isDismissed, dismiss] = useDismissed('crew.voiceHintDismissed');

	if (canTalk || isDismissed || isSettingUp) {
		return null;
	}

	return (
		<div className="os-hint-line">
			<span>
				Want to talk to it?{' '}
				<button type="button" className="os-link" onClick={() => roots.run(ROOT_VOICE_KEYS)}>
					Add the voice keys
				</button>
			</span>
			<button type="button" className="os-icon-btn sm" aria-label="Dismiss" onClick={dismiss}>
				✕
			</button>
		</div>
	);
};
