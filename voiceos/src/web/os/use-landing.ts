// A form whose words crew has taken but not yet acted on: it stays, held, until what it made shows in the
// live list, and lets go with its words still in it when nothing comes (crew refused it after all).
import { useEffect, useRef, useState } from 'react';

const GIVE_UP_MS = 10_000;

export type Landing = 'idle' | 'sent' | 'missing';

interface LandingParams {
	hasLanded: boolean;
	onLanded: () => void;
}

export const useLanding = ({ hasLanded, onLanded }: LandingParams) => {
	const [landing, setLanding] = useState<Landing>('idle');
	const done = useRef(onLanded);

	done.current = onLanded;

	useEffect(() => {
		if (landing !== 'idle' && hasLanded) {
			setLanding('idle');
			done.current();
		}
	}, [landing, hasLanded]);

	useEffect(() => {
		if (landing !== 'sent') {
			return;
		}

		const timer = setTimeout(() => setLanding('missing'), GIVE_UP_MS);

		return () => clearTimeout(timer);
	}, [landing]);

	return { landing, setLanding };
};
