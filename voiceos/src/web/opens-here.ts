// Whether a dev server's address opens from this page, pure: "localhost" is only that server on the
// machine it runs on, never on a phone, over Tailscale, or for another machine's.
import { isPhonePath } from './phone.js';

const LOOPBACK = /^(localhost|127(\.\d+){3}|0\.0\.0\.0|\[::1\]|.+\.localhost)$/;

const isLoopback = (hostname: string): boolean => LOOPBACK.test(hostname);

// The page's own address: over Tailscale or the proxy it is open on another computer, and a phone's
// link has its own path.
export interface PageAddress {
	hostname: string;
	pathname: string;
}

interface OpensHereParams {
	url: string;
	// The server runs on another machine than crew's own.
	isRemote: boolean;
	page: PageAddress;
}

// Open on the computer crew runs on.
export const isLocalPage = (page: PageAddress): boolean =>
	isLoopback(page.hostname) && !isPhonePath(page.pathname);

export const opensHere = ({ url, isRemote, page }: OpensHereParams): boolean =>
	!isLoopback(new URL(url).hostname) || (!isRemote && isLocalPage(page));

// A link in what a session wrote. Anything but a full address is left as it is. No URL.canParse: an
// older iPad's Safari has none.
export const isLinkOutOfReach = (href: string | undefined, page: PageAddress): boolean => {
	try {
		return href !== undefined && !opensHere({ url: href, isRemote: false, page });
	} catch {
		return false;
	}
};
