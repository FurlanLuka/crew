// Voice on as the tab opens (auto-voice.ts): once per visit, when the session's connection first
// opens. Leaving the tab turns it off (OsWorkspace), so the next visit starts it again. Returns
// the message of a start the browser blocked, for the tap hint; null otherwise.
import { useSessionClient, useWorkspace } from './workspace/use-workspace.js';
import { useEffect, useRef, useState } from 'react';
import { useOsActions } from './os-context.js';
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
	const { canTalk } = useOsActions();
	const workspace = useSessionClient();
	const hasTried = useRef(false);
	const [state, setState] = useState<AutoVoice>(AUTO_NONE);

	useEffect(() => {
		if (hasTried.current || connection !== 'open') {
			return;
		}

		hasTried.current = true;

		// A key added later turns nothing on by itself: the button is there then.
		if (canTalk && !isVoiceOffHere() && workspace.setVoice(true)) {
			setState(AUTO_TRYING);
		}
	}, [connection, workspace, canTalk]);

	// Offline, voice is off because the page is: that is the connection line's to say
	useEffect(() => {
		if (connection === 'open') {
			setState((current) => autoVoiceStep(current, voice));
		}
	}, [connection, voice]);

	useEffect(() => onVoiceChosen(() => setState(AUTO_NONE)), []);

	return state.kind === 'blocked' ? { message: state.message } : null;
};
