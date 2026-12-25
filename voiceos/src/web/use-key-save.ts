// Saving one voice key through crew: the typed key, on the page only until crew has it, and what crew
// said of it.
import { type FormEvent, useState } from 'react';
import { LOCAL_MACHINE } from '../shared/machine-ref.js';
import type { VoiceKeyName } from '../shared/voice-keys.js';
import { isOk, readCrewLine, runCrew } from './setup/api.js';

export interface KeySave {
	// null: the form is closed.
	value: string | null;
	setValue: (value: string | null) => void;
	result: { isOk: boolean; text: string } | null;
	isBusy: boolean;
	save: (event: FormEvent) => Promise<void>;
}

export const useKeySave = (name: VoiceKeyName, onSaved?: () => void): KeySave => {
	const [value, setValue] = useState<string | null>(null);
	const [result, setResult] = useState<KeySave['result']>(null);
	const [isBusy, setIsBusy] = useState(false);

	const save = async (event: FormEvent) => {
		event.preventDefault();

		if (!value?.trim()) {
			return;
		}

		setIsBusy(true);
		const reply = await runCrew(LOCAL_MACHINE, { type: 'keys_set', name, value: value.trim() });
		setIsBusy(false);
		setResult({
			isOk: isOk(reply),
			text: readCrewLine(reply) || (isOk(reply) ? 'Saved.' : 'Not saved.'),
		});

		if (isOk(reply)) {
			setValue(null);
			onSaved?.();
		}
	};

	return { value, setValue, result, isBusy, save };
};
