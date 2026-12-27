// Without the voice keys everything but talking works: one quiet line says so above the box, until
// it is waved away in this browser. Never during the first run: its first step had the keys, and nothing
// leads out of it.
import { useState } from 'react';
import { ROOT_VOICE_KEYS } from './root-ids.js';
import { useOsActions, useSetupInfo } from './os-context.js';
import { useRootChip } from './use-root-chip.js';

const DISMISSED_KEY = 'crew.voiceHintDismissed';

const readDismissed = (): boolean => {
	try {
		return localStorage.getItem(DISMISSED_KEY) === '1';
	} catch {
		return false;
	}
};

const writeDismissed = (): void => {
	try {
		localStorage.setItem(DISMISSED_KEY, '1');
	} catch {
		// Blocked storage: the line comes back on the next load.
	}
};

export const VoiceOffLine = () => {
	const { canTalk } = useOsActions();
	const { isOn: isSettingUp } = useSetupInfo();
	const roots = useRootChip();
	const [isDismissed, setIsDismissed] = useState(readDismissed);

	if (canTalk || isDismissed || isSettingUp) {
		return null;
	}

	return (
		<div className="os-voice-off">
			<span>
				Want to talk to it?{' '}
				<button type="button" className="os-link" onClick={() => roots.run(ROOT_VOICE_KEYS)}>
					Add the voice keys
				</button>
			</span>
			<button
				type="button"
				className="os-icon-btn sm"
				aria-label="Dismiss"
				onClick={() => {
					writeDismissed();
					setIsDismissed(true);
				}}
			>
				✕
			</button>
		</div>
	);
};
