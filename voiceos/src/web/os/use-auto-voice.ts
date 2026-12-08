// Voice on as the tab opens (auto-voice.ts): once per visit, when generative-ui's connection first
// opens. Leaving the tab turns it off (GenuiWorkspace), so the next visit starts it again. Returns
// the message of a start the browser blocked, for the tap hint; null otherwise.
import { useSessionClient, useWorkspace } from '@furlanluka/gen-ui-react/use-workspace';
import { useEffect, useRef, useState } from 'react';
import {
	AUTO_NONE,
	AUTO_TRYING,
	type AutoVoice,
	autoVoiceStep,
	isVoiceOffHere,
	onVoiceChosen,
} from './auto-voice.js';

export const useAutoVoice = (): { message: string } | null => {
	const { connection, voice } = useWorkspace();
	const genui = useSessionClient();
	const hasTried = useRef(false);
	const [state, setState] = useState<AutoVoice>(AUTO_NONE);

	useEffect(() => {
		if (hasTried.current || connection !== 'open') {
			return;
		}

		hasTried.current = true;

		if (!isVoiceOffHere() && genui.setVoice(true)) {
			setState(AUTO_TRYING);
		}
	}, [connection, genui]);

	useEffect(() => {
		setState((current) => autoVoiceStep(current, voice.status, voice.message));
	}, [voice.status, voice.message]);

	useEffect(() => onVoiceChosen(() => setState(AUTO_NONE)), []);

	return state.kind === 'blocked' ? { message: state.message } : null;
};
