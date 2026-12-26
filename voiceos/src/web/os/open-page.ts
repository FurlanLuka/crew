// A dev server's page in a new tab, asked for by voice. No click is behind it, so a browser may block
// the tab: then its link is handed to the toasts, and a tap opens it.
import type { MutationResult } from '../../shared/os-protocol.js';
import { machineOf } from '../../shared/machine-ref.js';
import { isPhonePath } from '../phone.js';

export interface PageLink {
	name: string;
	url: string;
}

type BlockedListener = (link: PageLink) => void;

const blockedListeners = new Set<BlockedListener>();

export const onBlockedPage = (listener: BlockedListener): (() => void) => {
	blockedListeners.add(listener);

	return () => {
		blockedListeners.delete(listener);
	};
};

const LOOPBACK = /^(localhost|127(\.\d+){3}|\[::1\]|.+\.localhost)$/;

const isLoopback = (hostname: string): boolean => LOOPBACK.test(hostname);

// "noopener" as a feature makes window.open answer null even when the tab opened.
const openTab = (url: string): boolean => {
	const tab = window.open(url, '_blank');

	if (tab) {
		tab.opener = null;
	}

	return tab !== null;
};

interface OpenPageParams extends PageLink {
	workstream: string;
	// This page's own address: over Tailscale or the proxy it is open on another computer, and a phone's
	// link has its own path.
	page: { hostname: string; pathname: string };
	open?: (url: string) => boolean;
}

export const openPage = ({
	name,
	url,
	workstream,
	page,
	open = openTab,
}: OpenPageParams): MutationResult => {
	const machine = machineOf(workstream);
	const address = new URL(url);
	const isElsewhere = machine !== null || !isLoopback(page.hostname) || isPhonePath(page.pathname);

	// Its address only means that server on the machine it runs on.
	if (isLoopback(address.hostname) && isElsewhere) {
		return {
			status: 'conflict',
			speech: `${name} only opens on ${machine ?? 'the computer it runs on'}: its address is ${address.host}.`,
		};
	}

	if (open(url)) {
		return { status: 'done', isStepless: true, speech: `Opened ${name} in a new tab.` };
	}

	for (const listener of blockedListeners) {
		listener({ name, url });
	}

	return {
		status: 'done',
		isStepless: true,
		speech: `Your browser blocked the new tab. Tap Open to see ${name}.`,
	};
};
