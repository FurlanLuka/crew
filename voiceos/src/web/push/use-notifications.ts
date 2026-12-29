// The phone's notifications as a card shows them: where they stand, and the switches.
import { useCallback, useEffect, useState } from 'react';
import type { ApiPush } from '../../api/schema.js';
import { clientLog } from '../client-log.js';
import { describeObstacle, type NotificationState, stateOf } from './notification-state.js';
import {
	bringTogether,
	clearShown,
	readFacts,
	readPush,
	readStanding,
	RefusedByCrew,
	saveWantsFinished,
	sendTest,
	turnOff,
	turnOn,
	UntrustedAddress,
} from './notifications.js';

const FAILED =
	"Couldn't reach crew or the phone's push service. Check the connection and try again.";
const NOT_ALLOWED = 'Not turned on. Try again and choose Allow.';
const UNTRUSTED =
	"This phone doesn't trust crew's certificate yet. On the computer, Settings → Addresses and proxy → Trust on other devices says how. Or use Tailscale, with a new code.";

export interface Notifications {
	// null: not read yet, or it could not be.
	state: NotificationState | null;
	// What stands in the way of turning them on; null: nothing.
	obstacle: string | null;
	wantsFinished: boolean;
	// The last one never got through.
	hasFailed: boolean;
	isBusy: boolean;
	// What the last press came to, or why they could not be read or mended since.
	line: string | null;
	// Reads them again, when that is what failed.
	retry: () => void;
	turnOn: () => void;
	turnOff: () => void;
	setWantsFinished: (wantsFinished: boolean) => void;
	sendTest: () => void;
}

const logFailure = (what: string, error: unknown): void =>
	clientLog('warn', 'push', `${what} failed`, {
		error: error instanceof Error ? `${error.name}: ${error.message}` : 'unknown',
	});

const describeFailure = (error: unknown): string => {
	if (error instanceof UntrustedAddress) {
		return UNTRUSTED;
	}

	return error instanceof RefusedByCrew ? error.message : FAILED;
};

// isPhoneKey: a browser with the main token gets none.
export const useNotifications = (isPhoneKey: boolean): Notifications => {
	const [push, setPush] = useState<ApiPush | null>(null);
	const [facts, setFacts] = useState(readFacts);
	// What the last press came to.
	const [said, setSaid] = useState<string | null>(null);
	// Why they could not be read, mended, turned on or off, until they are: each look tries again.
	const [trouble, setTrouble] = useState<string | null>(null);
	const [isBusy, setIsBusy] = useState(false);

	const refresh = useCallback(async () => {
		setFacts(readFacts());

		try {
			setPush(await bringTogether());
			setTrouble(null);
		} catch (error) {
			logFailure('reading', error);
			setTrouble(describeFailure(error));
			// Where they stand all the same: with no state there is no button to try again with.
			await readStanding().then(setPush, () => undefined);
		}
	}, []);

	// Again on coming back: the permission is changed in the phone's own settings.
	useEffect(() => {
		if (!isPhoneKey) {
			return;
		}

		const onVisible = () => {
			if (document.visibilityState === 'visible') {
				void refresh();
			}
		};

		void refresh();
		document.addEventListener('visibilitychange', onVisible);

		return () => document.removeEventListener('visibilitychange', onVisible);
	}, [isPhoneKey, refresh]);

	const run = async (
		what: string,
		act: () => Promise<string | null>,
		sayFailure = setSaid,
	): Promise<void> => {
		setIsBusy(true);
		setSaid(null);
		setTrouble(null);

		try {
			setSaid(await act());
			// Of a mend that was under way when it was pressed.
			setTrouble(null);
		} catch (error) {
			logFailure(what, error);
			sayFailure(describeFailure(error));
		} finally {
			setFacts(readFacts());
			setIsBusy(false);
		}
	};

	const state = isPhoneKey && push ? stateOf(facts, push.mine !== null) : null;

	return {
		state,
		obstacle: state && describeObstacle(state, facts),
		wantsFinished: push?.mine?.wantsFinished ?? false,
		hasFailed: push?.mine?.hasFailed ?? false,
		isBusy,
		line: trouble ?? said,
		retry: () => void refresh(),
		turnOn: () =>
			void run(
				'turning on',
				async () => {
					const turned = await turnOn();

					if (turned === 'not_allowed') {
						return readFacts().permission === 'denied' ? null : NOT_ALLOWED;
					}

					setPush(turned);

					return null;
				},
				setTrouble,
			),
		turnOff: () =>
			void run(
				'turning off',
				async () => {
					await turnOff();
					setPush((current) => current && { ...current, mine: null });

					return null;
				},
				setTrouble,
			),
		setWantsFinished: (wantsFinished) =>
			void run('saving', async () => {
				setPush(await saveWantsFinished(wantsFinished));

				return null;
			}),
		sendTest: () =>
			void run('test', async () => {
				await sendTest();
				setPush(await readPush());

				return 'Sent. It shows on this phone in a moment.';
			}),
	};
};

// The phones that get them, for the computer's list of devices.
export const useNotifiedPhones = (isPhoneKey: boolean): string[] => {
	const [phones, setPhones] = useState<string[]>([]);

	useEffect(() => {
		if (!isPhoneKey) {
			// Only a word beside a device: a list that cannot be read leaves it out.
			readPush().then(
				(push) => setPhones(push.phones),
				() => undefined,
			);
		}
	}, [isPhoneKey]);

	return phones;
};

// While the app is open: its two halves whole again once, and what it showed cleared on every look.
export const useNotificationUpkeep = (isPhoneKey: boolean): void => {
	useEffect(() => {
		if (!isPhoneKey) {
			return;
		}

		const clear = () => {
			if (document.visibilityState === 'visible') {
				clearShown().catch(() => undefined);
			}
		};

		clear();
		bringTogether().catch((error: unknown) => logFailure('upkeep', error));

		document.addEventListener('visibilitychange', clear);

		return () => document.removeEventListener('visibilitychange', clear);
	}, [isPhoneKey]);
};
