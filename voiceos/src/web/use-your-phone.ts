// Pairing a phone and serving this Mac on Tailscale: what both settings pages (Chat's and Voice OS's)
// do with crew's phone commands. The code's link holds a key: it lives here, on the page, and nowhere
// else.
import { useState } from 'react';
import { noteCrewChange, useCrewChange } from './crew-changes.js';
import type { SetupCommand } from '../crew/commands.js';
import { LOCAL_MACHINE } from '../shared/machine-ref.js';
import { isOk, readCrewLine, runCrew, useCrew } from './setup/api.js';
import { describeTrust } from './setup/settings/settings.js';
import { isPhoneCode, type PhoneCode, type PhoneRow, type TailscaleStatus } from './your-phone.js';

export interface YourPhone {
	phones: PhoneRow[];
	tailscale: TailscaleStatus | null;
	code: PhoneCode | null;
	// Why the last command did not go through.
	line: string | null;
	trustLine: string | null;
	isBusy: boolean;
	newCode: () => Promise<void>;
	trust: () => Promise<void>;
	revoke: (id: string) => Promise<void>;
	setServing: (isOn: boolean) => Promise<void>;
}

// isPhoneKey: signed in with a phone's own key, which the server lets read phones and nothing more.
export const useYourPhone = (isPhoneKey: boolean): YourPhone => {
	const phones = useCrew<PhoneRow[]>(LOCAL_MACHINE, { type: 'phones_ls' });
	const tailscale = useCrew<TailscaleStatus>(
		LOCAL_MACHINE,
		isPhoneKey ? null : { type: 'tailscale_status' },
	);
	const [code, setCode] = useState<PhoneCode | null>(null);
	const [line, setLine] = useState<string | null>(null);
	const [trustLine, setTrustLine] = useState<string | null>(null);
	const [isBusy, setIsBusy] = useState(false);

	useCrewChange('phones', phones.refresh);

	const run = async (command: SetupCommand, fallback: string) => {
		setIsBusy(true);
		const reply = await runCrew(LOCAL_MACHINE, command);
		setIsBusy(false);
		setLine(isOk(reply) ? null : readCrewLine(reply) || fallback);

		return reply;
	};

	return {
		phones: phones.data ?? [],
		tailscale: tailscale.data,
		code,
		line,
		trustLine,
		isBusy,
		newCode: async () => {
			const reply = await run({ type: 'phones_add' }, 'No code made.');

			if (isOk(reply) && isPhoneCode(reply.json)) {
				setCode(reply.json);
				setTrustLine(null);
			}

			noteCrewChange('phones');
		},
		trust: async () => {
			const reply = await runCrew(LOCAL_MACHINE, { type: 'proxy_trust' });

			setTrustLine(
				(isOk(reply) && 'json' in reply ? describeTrust(reply.json) : null) ??
					(readCrewLine(reply) || 'crew could not say how to trust its certificate.'),
			);
		},
		revoke: async (id) => {
			await run({ type: 'phones_rm', id }, 'Not revoked.');
			// The code on screen was that phone's: it no longer opens anything.
			setCode((shown) => (shown?.id === id ? null : shown));
			noteCrewChange('phones');
		},
		setServing: async (isOn) => {
			await run({ type: isOn ? 'tailscale_serve' : 'tailscale_off' }, 'Tailscale did not change.');
			tailscale.refresh();
		},
	};
};

// How many phones and tablets have a key; null before crew says.
export const usePhoneCount = (): number | null => {
	const phones = useCrew<PhoneRow[]>(LOCAL_MACHINE, { type: 'phones_ls' });

	useCrewChange('phones', phones.refresh);

	return phones.data?.length ?? null;
};
