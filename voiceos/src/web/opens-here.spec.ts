import { describe, expect, it } from 'bun:test';
import { isLinkOutOfReach, opensHere } from './opens-here.js';

const HERE = { hostname: 'localhost', pathname: '/chat/workstreams' };
const LOCAL = 'http://localhost:4200';

describe('opensHere', () => {
	it.each([
		['this computer, its own server', LOCAL, false, HERE, true],
		['another machine’s localhost', LOCAL, true, HERE, false],
		['a phone’s link', LOCAL, false, { hostname: 'localhost', pathname: '/phone/key' }, false],
		['over Tailscale', LOCAL, false, { ...HERE, hostname: 'mac.tail1.ts.net' }, false],
		['a proxy address, from anywhere', 'http://web.192.168.1.20.nip.io', true, HERE, true],
	])('%s', (_, url, isRemote, page, opens) => {
		expect(opensHere({ url, isRemote, page })).toBe(opens);
	});
});

describe('isLinkOutOfReach', () => {
	const away = { ...HERE, hostname: 'mac.tail1.ts.net' };

	it.each([
		['localhost, on crew’s computer', LOCAL, HERE, false],
		['localhost, on another device', LOCAL, away, true],
		['every address of its own, on another device', 'http://0.0.0.0:4200', away, true],
		['a site, on another device', 'https://example.com', away, false],
		['no full address', '#top', away, false],
		['none', undefined, away, false],
	])('%s', (_, href, page, isOut) => expect(isLinkOutOfReach(href, page)).toBe(isOut));
});
