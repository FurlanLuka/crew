// The page with nothing to press in its bar: before the tab is ready, and while the first project is
// set up, when no link leads away from it.
import type { ReactNode } from 'react';
import { useIsSmall } from '../small-screen.js';

export const WORDMARK = (
	<>
		crew <span>Chat</span>
	</>
);

export const BareBar = () => (
	<header className="os-top">
		<span className="os-brand">{WORDMARK}</span>
	</header>
);

export const BareShell = ({ children }: { children: ReactNode }) => (
	<div className={`os ${useIsSmall() ? 'os-phone' : ''}`}>
		<BareBar />
		{children}
	</div>
);
