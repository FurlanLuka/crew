// crew's server stopped under Home or Set up: said until it is back. Chat says its own (os/ConnectionLine.tsx).
import { useEffect, useState } from 'react';
import type { ConnectionStatus } from '../use-connection.js';

// A blip shorter than this (a reload of the server) is not worth a banner.
const BANNER_DELAY_MS = 1200;

interface ConnectionBannerProps {
	status: ConnectionStatus;
}

export const ConnectionBanner = ({ status }: ConnectionBannerProps) => {
	const [isShown, setIsShown] = useState(false);
	const isDown = status === 'closed' || status === 'connecting';
	const [hasOpened, setHasOpened] = useState(status === 'open');

	useEffect(() => {
		if (status === 'open') {
			setHasOpened(true);
		}
	}, [status]);

	useEffect(() => {
		if (!isDown || !hasOpened) {
			setIsShown(false);

			return;
		}

		const timer = setTimeout(() => setIsShown(true), BANNER_DELAY_MS);

		return () => clearTimeout(timer);
	}, [isDown, hasOpened]);

	if (!isShown) {
		return null;
	}

	return (
		<div className="conn" role="status">
			<span className="dot run" />
			<b>crew's server stopped</b>
			<span>
				reconnecting… run <code>crew</code> in a terminal to start it again
			</span>
		</div>
	);
};
